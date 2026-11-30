create or replace function public.leaderboard_team_board(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  -- The bar Sam set: $5,000 of annual premium in the board's month. src/lib/leaderboardBoard.ts
  -- carries the same number (BOARD_MONTHLY_MINIMUM) and a test holds the two together.
  v_minimum constant numeric := 5000;
  v_uid uuid := auth.uid();
  v_month_start date;
  v_month_end date;
  v_full boolean;
  v_team boolean;
  v_contract_income boolean;
  v_viewer_keys text[];
  v_out jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in to see the leaderboard' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end <= p_start or p_end - p_start > 62 then
    raise exception 'Invalid board window' using errcode = '22023';
  end if;

  v_month_start := date_trunc('month', (p_end - 1)::timestamp)::date;
  v_month_end := (v_month_start + interval '1 month')::date;
  v_full := public.api_is_full_reader();
  v_contract_income := public.apex_is_admin();
  v_team := public.leaderboard_viewer_is_teammate();

  -- The caller's own board keys: every agent record on this login, canonicalised.
  select coalesce(array_agg(distinct coalesce(m.canonical_agent_id, a.id)::text), '{}'::text[])
    into v_viewer_keys
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
   where a.user_id = v_uid;

  with base as materialized (
    select coalesce(t.agent_id::text, 'name:' || lower(btrim(t.agent_name))) as agent_key,
           t.agent_id, t.agent_name, t.annual_premium, t.posted_date, t.direct_estimate, t.row_key
      from public.v_production_comp_truth t
     where t.origin is distinct from 'external_daily_gap'
       and (t.agent_id is not null or nullif(btrim(t.agent_name), '') is not null)
  ),
  month_totals as (
    select b.agent_key, sum(b.annual_premium) as month_ap, count(*) as month_deals
      from base b
     where b.posted_date >= v_month_start and b.posted_date < v_month_end
     group by b.agent_key
  ),
  window_totals as (
    select b.agent_key, b.agent_id, min(b.agent_name) as raw_name, count(*) as deals,
           sum(b.annual_premium) as ap, sum(b.direct_estimate) as est
      from base b
     where b.posted_date >= p_start and b.posted_date < p_end
     group by b.agent_key, b.agent_id
  ),
  qualified as (
    select w.*, mt.month_ap
      from window_totals w
      join month_totals mt on mt.agent_key = w.agent_key
     where mt.month_ap >= v_minimum
       and w.ap > 0
  ),
  first_policy as (
    select b.agent_key, min(b.posted_date) as first_on
      from base b
     where b.agent_key in (select q.agent_key from qualified q)
     group by b.agent_key
  ),
  agency as (
    select b.agent_key, mode() within group (order by mv.agency) as agency
      from base b
      join public.mv_production_comp_truth mv on mv.row_key = b.row_key
     where b.posted_date >= p_start and b.posted_date < p_end
       and b.agent_key in (select q.agent_key from qualified q)
     group by b.agent_key
  ),
  recorded_comp as (
    select coalesce(m.canonical_agent_id,a.id) as agent_id
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id=a.id
    cross join lateral public.fn_agent_contract_pct(a.id) f
    where v_contract_income and f.pct between 0 and 200
      and coalesce(f.provenance,'unknown') <> 'unknown'
      and coalesce(m.canonical_agent_id,a.id) in (select w.agent_id from window_totals w)
    group by 1
  ),
  named as (
    select q.agent_key, q.agent_id, q.deals, q.ap, case when rc.agent_id is not null then q.est end as est, q.month_ap, fp.first_on, ag.agency,
           coalesce(
             case when pr.full_name like '%@%' then null else nullif(btrim(pr.full_name), '') end,
             case when a.display_name like '%@%' then null else nullif(btrim(a.display_name), '') end,
             case when q.raw_name like '%@%' then null else nullif(btrim(q.raw_name), '') end
           ) as name,
           case when pr.avatar_url like '%@%' then null else nullif(btrim(pr.avatar_url), '') end as avatar_url,
           coalesce(a.status = 'terminated' or coalesce(a.is_deactivated, false), false) as departed,
           (q.agent_key = any (v_viewer_keys)) as is_viewer,
           (v_full or (q.agent_id is not null and public.production_can_read_agent(q.agent_id))) as readable
      from qualified q
      left join recorded_comp rc on rc.agent_id=q.agent_id
      left join first_policy fp on fp.agent_key = q.agent_key
      left join agency ag on ag.agent_key = q.agent_key
      left join public.agents a on a.id = q.agent_id
      left join public.profiles pr on pr.id = a.profile_id
  ),
  ranked as (
    select n.*, row_number() over (order by n.ap desc, n.deals desc, n.name asc nulls last, n.agent_key) as rank
      from named n
  ),
  cheer_rows as (
    select c.to_agent_key, c.from_user_id, c.created_at,
           coalesce(
             (select case when p2.full_name like '%@%' then null else nullif(btrim(p2.full_name), '') end
                from public.agents a2 join public.profiles p2 on p2.id = a2.profile_id
               where a2.user_id = c.from_user_id
               order by a2.created_at desc limit 1),
             (select case when a3.display_name like '%@%' then null else nullif(btrim(a3.display_name), '') end
                from public.agents a3
               where a3.user_id = c.from_user_id
               order by a3.created_at desc limit 1),
             (select case when p4.full_name like '%@%' then null else nullif(btrim(p4.full_name), '') end
                from public.profiles p4
               where p4.user_id = c.from_user_id
               limit 1)
           ) as from_name
      from public.leaderboard_cheers c
     where c.month_start = v_month_start
       and c.to_agent_key in (select r.agent_key from ranked r)
  ),
  -- names: up to three cheerers, newest first, never the caller (the page says "You").
  cheers as (
    select cr.to_agent_key, count(*)::int as n, bool_or(cr.from_user_id = v_uid) as mine,
           (array_agg(cr.from_name order by cr.created_at desc)
              filter (where cr.from_name is not null and cr.from_user_id <> v_uid))[1:3] as names
      from cheer_rows cr
     group by cr.to_agent_key
  ),
  gap as (
    select mv.agency, count(*) as deals, sum(mv.annual_premium) as ap
      from public.mv_production_comp_truth mv
     where mv.origin = 'external_daily_gap'
       and mv.posted_date >= p_start and mv.posted_date < p_end
     group by mv.agency
  )
  select jsonb_build_object(
    'access', case when v_team then 'team' else 'none' end,
    'full_reader', v_full,
    'income_basis', case when v_contract_income then 'contract' else 'flat_80' end,
    'as_of', now(),
    'window_start', p_start,
    'window_end', p_end,
    'month_start', v_month_start,
    'month_end', v_month_end,
    'minimum', v_minimum,
    'rows', case when v_team then coalesce((
      select jsonb_agg(jsonb_build_object(
               'rank', r.rank,
               'agent_key', r.agent_key,
               'agent_id', r.agent_id,
               'name', r.name,
               'avatar_url', r.avatar_url,
               'deals', r.deals,
               'ap', round(r.ap, 2),
               'month_ap', round(r.month_ap, 2),
               'est_earnings', case when v_contract_income then round(r.est, 2) else round(r.ap * 0.80, 2) end,
               'readable', r.readable,
               'first_policy_date', r.first_on,
               'agency', r.agency,
               'departed', r.departed,
               'is_viewer', r.is_viewer,
               'cheers', coalesce(ch.n, 0),
               'cheered_by_me', coalesce(ch.mine, false),
               'cheer_names', coalesce(to_jsonb(ch.names), '[]'::jsonb)
             ) order by r.rank)
        from ranked r
        left join cheers ch on ch.to_agent_key = r.agent_key), '[]'::jsonb)
      else '[]'::jsonb end,
    'me', case when cardinality(v_viewer_keys) = 0 then null else (
      select jsonb_build_object(
               'month_ap', round(coalesce((select sum(mt.month_ap) from month_totals mt where mt.agent_key = any (v_viewer_keys)), 0), 2),
               'month_deals', coalesce((select sum(mt.month_deals) from month_totals mt where mt.agent_key = any (v_viewer_keys)), 0),
               'ap', round(coalesce((select sum(w.ap) from window_totals w where w.agent_key = any (v_viewer_keys)), 0), 2),
               'deals', coalesce((select sum(w.deals) from window_totals w where w.agent_key = any (v_viewer_keys)), 0),
               'est_earnings', (
                 select case when v_contract_income then round(sum(w.est) filter (where rc.agent_id is not null), 2)
                   else round(coalesce(sum(w.ap),0) * 0.80,2) end
                 from window_totals w left join recorded_comp rc on rc.agent_id=w.agent_id
                 where w.agent_key = any (v_viewer_keys)))
    ) end,
    'below_bar_ap', case when v_full then (
      select round(coalesce(sum(w.ap), 0), 2)
        from window_totals w
        left join month_totals mt on mt.agent_key = w.agent_key
       where coalesce(mt.month_ap, 0) < v_minimum
         and w.ap > 0
    ) end,
    'agency_gap', case when v_full then coalesce((
      select jsonb_agg(jsonb_build_object('agency', g.agency, 'deals', g.deals, 'ap', round(g.ap, 2)) order by g.ap desc)
        from gap g
       where g.ap > 0), '[]'::jsonb)
      else '[]'::jsonb end
  )
  into v_out;

  return v_out;
end;
$$;

revoke all on function public.leaderboard_team_board(date, date) from public, anon;
grant execute on function public.leaderboard_team_board(date, date) to authenticated, service_role;

comment on function public.leaderboard_team_board(date, date) is
  'Team production board. Income estimates use placed terms for admins and an 80 percent illustration for every other signed-in viewer.';

CREATE OR REPLACE FUNCTION public.leaderboard_board(p_start date, p_end date)
 RETURNS TABLE(agent_key text, agent_id uuid, agent_name text, avatar_url text, deals bigint, ap numeric, est_earnings numeric, lead_cost numeric, first_policy_date date, tenure_label text, weeks_with_agency integer, agency text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with visible as (
    select t.* from public.v_production_comp_truth t
    where t.origin is distinct from 'external_daily_gap'
      and (public.api_is_full_reader() or (t.agent_id is not null and public.production_can_read_agent(t.agent_id)))
  ), recorded_comp as (
    select coalesce(m.canonical_agent_id,a.id) as id
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id=a.id
    cross join lateral public.fn_agent_contract_pct(a.id) f
    where public.apex_is_admin() and f.pct between 0 and 200
      and coalesce(f.provenance,'unknown') <> 'unknown'
    group by 1
  ), grouped as (
    select coalesce(v.agent_id::text, 'name:' || lower(btrim(v.agent_name))) as agent_key, v.agent_id,
           min(v.agent_name) as raw_name, count(*) as deals, sum(v.annual_premium) as ap,
           case when public.apex_is_admin() then round(sum(v.direct_estimate) filter (where rc.id is not null),2)
                else round(sum(v.annual_premium) * 0.80,2) end as est_earnings, mode() within group (order by m.agency) as agency
    from visible v left join public.mv_production_comp_truth m on m.row_key = v.row_key
    left join recorded_comp rc on rc.id=v.agent_id
    where v.posted_date >= p_start and v.posted_date < p_end group by 1, 2
  ), lifetime as (
    select coalesce(t.agent_id::text, 'name:' || lower(btrim(t.agent_name))) as agent_key, min(t.posted_date) as first_policy_date
    from public.v_production_comp_truth t
    where t.origin is distinct from 'external_daily_gap'
      and coalesce(t.agent_id::text, 'name:' || lower(btrim(t.agent_name))) in (select g.agent_key from grouped g) group by 1
  ), producers as (
    select g.agent_key, g.agent_id, coalesce(pr.full_name, a.display_name, g.raw_name) as agent_name, pr.avatar_url,
      g.deals, g.ap, g.est_earnings, 0::numeric as lead_cost, l.first_policy_date,
      case when l.first_policy_date is null then 'New'
        when (now() at time zone 'America/Phoenix')::date - l.first_policy_date < 7 then ((now() at time zone 'America/Phoenix')::date - l.first_policy_date)::int || ' days in'
        when (now() at time zone 'America/Phoenix')::date - l.first_policy_date < 56 then (((now() at time zone 'America/Phoenix')::date - l.first_policy_date) / 7)::int || ' weeks in'
        when (now() at time zone 'America/Phoenix')::date - l.first_policy_date < 365 then (((now() at time zone 'America/Phoenix')::date - l.first_policy_date) / 30)::int || ' months in'
        else round((((now() at time zone 'America/Phoenix')::date - l.first_policy_date) / 365.0)::numeric, 1)::text || ' yrs in' end as tenure_label,
      greatest((((now() at time zone 'America/Phoenix')::date - l.first_policy_date) / 7)::int, 0) as weeks_with_agency, g.agency
    from grouped g left join lifetime l on l.agent_key = g.agent_key
    left join public.agents a on a.id = g.agent_id left join public.profiles pr on pr.id = a.profile_id
  ), gap as (
    -- Agency-level production not yet attributed to a seller. Visible to admins,
    -- and to anyone who can see the agency head (Vantage gap belongs to the head).
    select c.agency, count(*) as deals, sum(c.annual_premium) as ap, max(c.posted_date) as last_posted
    from public.mv_production_comp_truth c
    where c.origin = 'external_daily_gap' and c.posted_date >= p_start and c.posted_date < p_end
      and public.api_is_full_reader()
    group by c.agency
  )
  select * from producers
  union all
  select 'gap:' || g.agency, null::uuid, g.agency || ' · agency total (sellers not synced yet)', null,
         g.deals, g.ap, 0::numeric, 0::numeric, null::date, 'agency', 0, g.agency
  from gap g
  order by ap desc nulls last, deals desc, agent_name asc;
$function$;

