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
