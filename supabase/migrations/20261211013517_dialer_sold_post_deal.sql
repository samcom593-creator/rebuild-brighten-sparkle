-- Galaxy Dialer: Sold leads straight into Post a Deal (Sam, 2026-12-10: "when an agent clicks sold on lead, should
-- automatically shift into posting deal, put in the lead information that's already on the lead card, and have the agent
-- put in the remainder"). Izayah marked a 99-minute call Sold at 16:54 and kept dialing; no deal was ever posted.
--
-- The call screen opens the deal form itself on Sold. These two functions are the safety net: every Sold on the
-- caller's own dialer login in the last 14 days that has no posted deal for that person comes back until it is posted
-- or the agent says it was not a sale.

create table if not exists public.dialer_sale_dismissals (
  call_log_id bigint primary key references public.dialer_call_log (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  reason text not null default 'not_a_sale' check (reason in ('not_a_sale', 'posted')),
  created_at timestamptz not null default now()
);
comment on table public.dialer_sale_dismissals is 'MP-311 Galaxy Dialer: a Sold outcome that stops asking for a deal: posted from the call screen (posted) or the agent said it was a slip (not_a_sale). Written only by galaxy_dismiss_dialer_sale.';
alter table public.dialer_sale_dismissals enable row level security;
revoke all on public.dialer_sale_dismissals from anon, authenticated;

-- The caller's Sold calls with no deal yet. A deal counts when it carries the same phone (any agent, so a split
-- partner's post clears it too) or, for the caller's own deals, the same first and last name. Posted from a day before
-- the call on, so a deal typed while still on the phone counts. One row per person.
create or replace function public.galaxy_my_unposted_dialer_sales()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  with logins as (
    select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active
  ),
  mine as (
    select a.id from public.agents a where a.user_id = (select auth.uid())
  ),
  sales as (
    select c.id, c.first_name, c.last_name, c.state, c.campaign, c.created_at,
           right(regexp_replace(coalesce(nullif(c.phone, ''), c.vendor_lead_code, ''), '\D', '', 'g'), 10) as phone10
    from public.dialer_call_log c
    where c.status = 'SALE'
      and c.created_at > now() - interval '14 days'
      and c.dialer_user in (select dialer_user from logins)
      and not exists (select 1 from public.dialer_sale_dismissals x where x.call_log_id = c.id)
  ),
  open as (
    select distinct on (coalesce(nullif(s.phone10, ''), s.id::text)) s.*
    from sales s
    where not exists (
      select 1 from public.deals d
      where d.created_at >= s.created_at - interval '1 day'
        and (
          (length(s.phone10) = 10 and right(regexp_replace(coalesce(d.client_phone, ''), '\D', '', 'g'), 10) = s.phone10)
          or (d.agent_id in (select id from mine)
              and lower(trim(coalesce(d.client_first_name, ''))) = lower(trim(coalesce(s.first_name, '')))
              and lower(trim(coalesce(d.client_last_name, ''))) = lower(trim(coalesce(s.last_name, '')))
              and trim(coalesce(s.first_name, '')) <> '')
        )
    )
    order by coalesce(nullif(s.phone10, ''), s.id::text), s.created_at desc
  ),
  filed as (
    select o.*, f.date_of_birth, f.lead_type
    from open o
    left join lateral (
      select r.attrs ->> 'Date Of Birth' as date_of_birth, r.campaign as lead_type
      from public.readymode_leads r
      where length(o.phone10) = 10 and r.phone10 = o.phone10
      order by r.pulled_at desc nulls last
      limit 1
    ) f on true
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id::text,
    'first_name', f.first_name,
    'last_name', f.last_name,
    'phone10', f.phone10,
    'state', f.state,
    'campaign', f.campaign,
    'sold_at', f.created_at,
    'date_of_birth', f.date_of_birth,
    'lead_type', f.lead_type
  ) order by f.created_at desc), '[]'::jsonb)
  from filed f
$$;
revoke all on function public.galaxy_my_unposted_dialer_sales() from public, anon;
grant execute on function public.galaxy_my_unposted_dialer_sales() to authenticated;

-- Stop asking for this Sold: the agent posted it from the call screen ('posted', in case they changed the name and
-- number in the form) or says it was a slip ('not_a_sale'). Only their own login's Sold calls.
create or replace function public.galaxy_dismiss_dialer_sale(p_id bigint, p_reason text default 'not_a_sale')
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
begin
  if (select auth.uid()) is null then
    return jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  end if;
  if p_reason is null or p_reason not in ('not_a_sale', 'posted') then
    return jsonb_build_object('ok', false, 'reason', 'bad_reason');
  end if;
  if not exists (
    select 1
    from public.dialer_call_log c
    join public.dialer_agent_logins l on l.dialer_user = c.dialer_user and l.active and l.user_id = (select auth.uid())
    where c.id = p_id and c.status = 'SALE'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_yours');
  end if;
  insert into public.dialer_sale_dismissals (call_log_id, user_id, reason) values (p_id, (select auth.uid()), p_reason)
  on conflict (call_log_id) do nothing;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.galaxy_dismiss_dialer_sale(bigint, text) from public, anon;
grant execute on function public.galaxy_dismiss_dialer_sale(bigint, text) to authenticated;

-- Owner view (Sam 12-10: "look for deals ... if I wasn't there it would've went to a whole different carrier"). Every
-- Sold on the dialer in the window: who sold, the deal posted for it (carrier, premium, split partner and whether it went
-- through the partner's portal), or, when none was posted, what Ethos shows for that client (first name + last initial,
-- the way Ethos stores it). A Sold with no deal and no Ethos record went to another carrier, is still unwritten, or was
-- a slip. Owner only. Client shown as first name + last initial.
create or replace function public.galaxy_owner_dialer_sales(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_days int := greatest(1, least(coalesce(p_days, 14), 90));
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return (
    with sales as (
      select c.id, c.dialer_user, c.first_name, c.last_name, c.state, c.campaign, c.talk_seconds, c.created_at,
             right(regexp_replace(coalesce(nullif(c.phone, ''), c.vendor_lead_code, ''), '\D', '', 'g'), 10) as phone10,
             l.user_id
      from public.dialer_call_log c
      left join lateral (
        select x.user_id from public.dialer_agent_logins x where x.dialer_user = c.dialer_user order by x.active desc limit 1
      ) l on true
      where c.status = 'SALE'
        and c.created_at > now() - make_interval(days => v_days)
        and not exists (select 1 from public.user_roles r where r.user_id = l.user_id and r.role::text = 'admin')
    ),
    rows as (
      select s.*,
        (select coalesce(nullif(btrim(a.display_name), ''), a.agent_code) from public.agents a where a.user_id = s.user_id
          order by (a.canonical_agent_id is null or a.canonical_agent_id = a.id) desc limit 1) as agent_name,
        (select jsonb_build_object(
            'id', d.id::text,
            'posted_by', (select coalesce(nullif(btrim(a.display_name), ''), a.agent_code) from public.agents a where a.id = d.agent_id),
            'carrier', (select k.name from public.carriers k where k.id = d.carrier_id),
            'monthly', d.monthly_premium,
            'annual', coalesce(d.annualized_paid_premium, d.annual_premium),
            'posted_at', coalesce(d.posted_at, d.created_at),
            'partner', (select coalesce(nullif(btrim(a.display_name), ''), a.agent_code) from public.deal_comp_splits sp
                          join public.agents a on a.id = sp.partner_agent_id where sp.deal_id = d.id limit 1),
            'partner_portal', (select sp.used_partner_portal from public.deal_comp_splits sp where sp.deal_id = d.id limit 1))
          from public.deals d
          where d.created_at >= s.created_at - interval '1 day'
            and (
              (length(s.phone10) = 10 and right(regexp_replace(coalesce(d.client_phone, ''), '\D', '', 'g'), 10) = s.phone10)
              or (d.agent_id in (select a.id from public.agents a where a.user_id = s.user_id)
                  and lower(trim(coalesce(d.client_first_name, ''))) = lower(trim(coalesce(s.first_name, '')))
                  and lower(trim(coalesce(d.client_last_name, ''))) = lower(trim(coalesce(s.last_name, '')))
                  and trim(coalesce(s.first_name, '')) <> '')
            )
          order by d.created_at desc limit 1) as deal,
        (select x.reason from public.dialer_sale_dismissals x where x.call_log_id = s.id) as dismissed,
        (select jsonb_build_object('code_holder', b.agent_name, 'bucket', b.status_bucket, 'monthly', b.monthly_premium,
                                   'on_site', b.site_deal_id is not null)
          from public.carrier_book_policies b
          where b.carrier ilike 'ethos%'
            and trim(coalesce(s.first_name, '')) <> ''
            and lower(b.client_name) = lower(trim(s.first_name)) || ' ' || lower(left(trim(coalesce(s.last_name, '')), 1))
            and coalesce(b.sold_on, b.first_seen_on) >= (s.created_at at time zone 'America/Phoenix')::date - 1
          order by b.first_seen_on desc nulls last limit 1) as ethos
      from sales s
    )
    select jsonb_build_object(
      'days', v_days,
      'sales', coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id::text,
        'sold_at', r.created_at,
        'agent', coalesce(r.agent_name, r.dialer_user),
        'client', trim(coalesce(initcap(r.first_name), '') || ' ' || coalesce(upper(left(trim(r.last_name), 1)) || '.', '')),
        'state', r.state,
        'campaign', r.campaign,
        'talk_seconds', r.talk_seconds,
        'deal', r.deal,
        'dismissed', case when r.deal is null then r.dismissed end,
        'ethos', case when r.deal is null then r.ethos end
      ) order by (r.deal is null and r.dismissed is null) desc, r.created_at desc), '[]'::jsonb))
    from rows r
  );
end
$$;
revoke all on function public.galaxy_owner_dialer_sales(integer) from public, anon;
grant execute on function public.galaxy_owner_dialer_sales(integer) to authenticated;
