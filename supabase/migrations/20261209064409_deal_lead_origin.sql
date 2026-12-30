-- Where each posted deal's client came from: a pack we handed this agent, another lead of ours, or no lead of ours.
-- Sam, 2026-12-08: "People are posting deals ... using Penguin leads. I don't know how I didn't notice, but yeah,
-- make sure we notice. So we're not just putting leads in people's portals that aren't using our lead campaigns."
-- A deal carries no vendor name (its lead source is a type the agent picks: POS, Veteran, FEX), so the test is the
-- client: is their phone, or for this agent their name, in anything we own? If nothing matches, the lead was not ours.

create table if not exists galaxy_operations.deal_lead_origin (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  user_id uuid,
  sold_at timestamptz not null,
  origin text not null check (origin in ('pack', 'ours', 'outside', 'unknown')),
  matched_by text,
  checked_at timestamptz not null default now()
);
create index if not exists deal_lead_origin_user_sold on galaxy_operations.deal_lead_origin (user_id, sold_at);
alter table galaxy_operations.deal_lead_origin enable row level security;
revoke all on galaxy_operations.deal_lead_origin from public, anon, authenticated;
grant select on galaxy_operations.deal_lead_origin to service_role;

-- Judge every deal not judged yet, and look again at recent "outside" ones: the call log and new packs can land
-- after the deal is posted. A match always favours the agent: any trace of the client in our leads counts as ours.
create or replace function galaxy_operations.deal_lead_origin_refresh(p_recheck_days integer default 14, p_backfill_days integer default 150)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  with todo as (
    select d.id as deal_id, a.user_id,
           coalesce(d.posted_at, d.created_at) as sold_at,
           nullif(right(regexp_replace(coalesce(d.client_phone, ''), '\D', '', 'g'), 10), '') as p10,
           nullif(lower(btrim(d.client_first_name)), '') as fn,
           nullif(lower(btrim(d.client_last_name)), '') as ln
      from public.deals d
      join public.agents a on a.id = d.agent_id
      left join galaxy_operations.deal_lead_origin o on o.deal_id = d.id
     where d.duplicate_of_deal_id is null
       and coalesce(d.posted_at, d.created_at) > now() - make_interval(days => p_backfill_days)
       and (o.deal_id is null
            or (o.origin in ('outside', 'unknown') and o.sold_at > now() - make_interval(days => p_recheck_days))
            or o.sold_at is distinct from coalesce(d.posted_at, d.created_at)
            or o.user_id is distinct from a.user_id)
  ), judged as (
    select t.deal_id, t.user_id, t.sold_at,
      case
        when t.user_id is not null and length(t.p10) = 10 and exists (
               select 1 from public.lead_bundle_items i join public.lead_bundle_grants g on g.bundle_id = i.bundle_id
                where i.phone10 = t.p10 and g.user_id = t.user_id) then 'pack phone'
        when t.user_id is not null and t.fn is not null and t.ln is not null and exists (
               select 1 from public.lead_bundle_grants g join public.lead_bundle_items i on i.bundle_id = g.bundle_id
                where g.user_id = t.user_id and lower(i.last_name) = t.ln and lower(i.first_name) = t.fn) then 'pack name'
        when length(t.p10) = 10 and exists (select 1 from public.lead_bundle_items i where i.phone10 = t.p10) then 'another pack'
        when length(t.p10) = 10 and exists (select 1 from public.readymode_dialer_calls c where c.lead_phone10 = t.p10) then 'dialer call'
        when length(t.p10) = 10 and exists (select 1 from public.readymode_leads r where r.phone10 = t.p10) then 'dialer list'
        when length(t.p10) = 10 and exists (select 1 from public.client_leads c where c.phone_digits = t.p10) then 'lead book'
        when length(t.p10) = 10 and exists (select 1 from public.client_leads_age_out c where c.phone_digits = t.p10) then 'lead book'
        when t.user_id is not null and t.fn is not null and t.ln is not null and exists (
               select 1 from public.agents ca join public.readymode_dialer_calls c on c.agent_id = ca.id
                where ca.user_id = t.user_id
                  and c.call_started_at between t.sold_at - interval '90 days' and t.sold_at + interval '1 day'
                  and lower(c.lead_last_name) = t.ln and lower(c.lead_first_name) = t.fn) then 'call name'
        when (t.p10 is null or length(t.p10) <> 10) and (t.fn is null or t.ln is null) then 'nothing to match'
      end as matched_by
    from todo t
  )
  insert into galaxy_operations.deal_lead_origin (deal_id, user_id, sold_at, origin, matched_by, checked_at)
  select j.deal_id, j.user_id, j.sold_at,
         case when j.matched_by in ('pack phone', 'pack name') then 'pack'
              when j.matched_by = 'nothing to match' then 'unknown'
              when j.matched_by is null then 'outside'
              else 'ours' end,
         j.matched_by, now()
    from judged j
  on conflict (deal_id) do update
    set user_id = excluded.user_id, sold_at = excluded.sold_at, origin = excluded.origin,
        matched_by = excluded.matched_by, checked_at = excluded.checked_at;
  get diagnostics v_n = row_count;
  return jsonb_build_object('judged', v_n);
end $$;

-- Same shape as before. One change: the rule's clock restarts only on a sale that came from our leads.
-- A deal nobody has judged yet counts as ours until the next check (ten minutes at most).
create or replace function galaxy_operations.lead_scorecard()
returns table (
  user_id uuid, first_lead_at timestamptz, handed integer, live integer, unworked integer, worked integer,
  follow_ups integer, stale_unworked integer, last_worked_at timestamptz,
  sales integer, sales_all integer, last_sale_at timestamptz,
  counting_from timestamptz, worked_since integer,
  last_removed_at timestamptz, last_removed_kind text, last_removed_reason text
)
language sql stable security definer set search_path = '' as $$
  with seat as (
    select a.id as agent_id, a.user_id from public.agents a where a.user_id is not null
  ), sale as (
    select s.user_id, coalesce(d.posted_at, d.created_at) as sold_at,
           coalesce(o.origin, 'ours') <> 'outside' as ours
      from public.deals d join seat s on s.agent_id = d.agent_id
      left join galaxy_operations.deal_lead_origin o on o.deal_id = d.id
     where d.duplicate_of_deal_id is null
  ), hand as (
    select g.bundle_id, g.user_id, min(g.granted_at) as granted_at, bool_or(g.revoked_at is null) as open
      from public.lead_bundle_grants g group by g.bundle_id, g.user_id
  ), cut as (
    select distinct on (r.user_id) r.user_id, r.removed_at, r.kind, r.reason
      from galaxy_operations.lead_removal_runs r where r.restored_at is null
     order by r.user_id, r.removed_at desc
  ), mark as (
    select u.user_id,
           (select max(s.sold_at) from sale s where s.user_id = u.user_id and s.ours) as last_sale_at,
           c.removed_at as last_removed_at, c.kind as last_removed_kind, c.reason as last_removed_reason
      from (select distinct h.user_id from hand h) u left join cut c on c.user_id = u.user_id
  ), tally as (
    select h.user_id,
           min(h.granted_at) as first_lead_at,
           count(*)::int as handed,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null)::int as live,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status = 'new')::int as unworked,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status <> 'new')::int as worked,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null
                              and i.status in ('callback', 'appointment'))::int as follow_ups,
           count(*) filter (where h.open and b.archived_at is null and i.removed_at is null and i.status = 'new'
                              and h.granted_at < now() - interval '3 days')::int as stale_unworked,
           max(i.status_at) filter (where i.status <> 'new' and coalesce(i.status_by, h.user_id) = h.user_id) as last_worked_at,
           count(*) filter (where i.status <> 'new' and coalesce(i.status_by, h.user_id) = h.user_id
                              and i.status_at > coalesce(greatest(m.last_sale_at, m.last_removed_at), '-infinity'::timestamptz))::int
             as worked_since
      from hand h
      join public.lead_bundles b on b.id = h.bundle_id
      join public.lead_bundle_items i on i.bundle_id = b.id
      join mark m on m.user_id = h.user_id
     group by h.user_id
  )
  select t.user_id, t.first_lead_at, t.handed, t.live, t.unworked, t.worked, t.follow_ups, t.stale_unworked, t.last_worked_at,
         (select count(*)::int from sale s where s.user_id = t.user_id and s.sold_at >= t.first_lead_at) as sales,
         (select count(*)::int from sale s where s.user_id = t.user_id) as sales_all,
         m.last_sale_at,
         greatest(m.last_sale_at, m.last_removed_at) as counting_from,
         t.worked_since, m.last_removed_at, m.last_removed_kind, m.last_removed_reason
    from tally t join mark m on m.user_id = t.user_id;
$$;

-- The sweep judges new deals first, so a sale posted a minute ago is counted for what it is.
create or replace function galaxy_operations.lead_waste_sweep(p_dry_run boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; v_out jsonb := '[]'::jsonb; v_res jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:lead-waste-sweep', 0)) then
    return jsonb_build_object('skipped', 'another sweep is running');
  end if;
  perform galaxy_operations.deal_lead_origin_refresh();
  for c in
    select k.* from galaxy_operations.lead_scorecard() k
     where k.live > 0 and k.worked_since >= galaxy_operations.lead_waste_limit()
       and (k.last_sale_at is null or k.last_sale_at < now() - galaxy_operations.lead_waste_grace())
       and not galaxy_operations.lead_rule_exempt(k.user_id)
     order by k.worked_since desc
  loop
    if p_dry_run then
      v_res := jsonb_build_object('would_return', c.live);
    else
      v_res := galaxy_operations.lead_remove_all_as(
        c.user_id,
        format('%s leads worked since the last sale from our leads, no sale', c.worked_since),
        null, 'rule');
    end if;
    v_out := v_out || jsonb_build_object('user_id', c.user_id, 'worked_since', c.worked_since,
                                         'live', c.live, 'sales', c.sales, 'result', v_res);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'limit', galaxy_operations.lead_waste_limit(), 'cut', v_out);
end $$;

-- The board splits every holder's sales: from the packs we handed them, from another lead of ours, from no lead
-- of ours. "outside" marks someone who holds our leads while most of their sales come from somewhere else.
create or replace function public.lead_scoreboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.rank, t.worked_since desc, t.handed desc), '[]'::jsonb) into v
  from (
    select c.user_id,
           coalesce((select a.display_name from public.agents a where a.user_id = c.user_id
                      order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'Agent') as name,
           c.first_lead_at, c.handed, c.live, c.unworked, c.worked, c.follow_ups, c.stale_unworked, c.last_worked_at,
           c.sales, c.sales_all, c.last_sale_at, c.counting_from, c.worked_since,
           s.sales_pack, s.sales_pack + s.sales_ours_other as sales_ours, s.sales_outside, s.last_outside_sale_at,
           case when s.sales_pack + s.sales_ours_other > 0
                then round(c.handed::numeric / (s.sales_pack + s.sales_ours_other))::int end as leads_per_sale,
           c.last_removed_at, c.last_removed_kind, c.last_removed_reason,
           e.exempt,
           galaxy_operations.lead_waste_limit() as waste_limit,
           v.verdict,
           case v.verdict when 'waste' then 0 when 'outside' then 1 when 'close' then 2 when 'not_working' then 3
                          when 'removed' then 4 when 'ok' then 5 else 6 end as rank
      from galaxy_operations.lead_scorecard() c
      cross join lateral (select galaxy_operations.lead_rule_exempt(c.user_id) as exempt) e
      cross join lateral (
        select count(*) filter (where o.origin = 'pack')::int as sales_pack,
               count(*) filter (where o.origin in ('ours', 'unknown'))::int as sales_ours_other,
               count(*) filter (where o.origin = 'outside')::int as sales_outside,
               max(o.sold_at) filter (where o.origin = 'outside') as last_outside_sale_at
          from galaxy_operations.deal_lead_origin o
          join public.deals d on d.id = o.deal_id and d.duplicate_of_deal_id is null
         where o.user_id = c.user_id and o.sold_at >= c.first_lead_at) s
      cross join lateral (select case
             when c.live = 0 and c.last_removed_at > now() - interval '30 days' then 'removed'
             when c.live = 0 then 'none'
             when not e.exempt and c.worked_since >= galaxy_operations.lead_waste_limit()
                  and (c.last_sale_at is null or c.last_sale_at < now() - galaxy_operations.lead_waste_grace()) then 'waste'
             when not e.exempt and s.sales_outside >= 3 and s.sales_outside > s.sales_pack + s.sales_ours_other then 'outside'
             when not e.exempt and c.worked_since >= galaxy_operations.lead_waste_limit() * 3 / 4 then 'close'
             when c.stale_unworked >= 25 then 'not_working'
             else 'ok' end as verdict) v
  ) t;
  return v;
end $$;

revoke all on function galaxy_operations.deal_lead_origin_refresh(integer, integer) from public, anon, authenticated;
grant execute on function galaxy_operations.deal_lead_origin_refresh(integer, integer) to service_role;

select galaxy_operations.deal_lead_origin_refresh();
