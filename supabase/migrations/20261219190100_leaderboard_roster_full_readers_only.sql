-- Leaderboard: the list of active agents with no sale in the window goes to full readers only.
--
-- Sam 2026-12-18: agent-facing surfaces never name a teammate who has not sold. Until now
-- leaderboard_team_board() sent roster_without_sales to every signed-in teammate (about 167
-- names) and the page listed them under the board. The page now shows full readers a count and
-- a link to My Team; this stops the names leaving the server for everyone else.
--
-- Body is the live definition (pg_get_functiondef, 2026-12-19) with one change:
-- roster_without_sales is gated on v_full instead of v_team. Same signature, no data writes.

CREATE OR REPLACE FUNCTION public.leaderboard_team_board(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  -- The bar Sam set: $5,000 of annual premium in the board's month. src/lib/leaderboardBoard.ts
  -- carries the same number (BOARD_MONTHLY_MINIMUM) and a test holds the two together.
  v_minimum constant numeric := 0;
  v_uid uuid := auth.uid();
  v_month_start date;
  v_month_end date;
  v_full boolean;
  v_team boolean;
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
  v_team := public.leaderboard_viewer_is_teammate();

  -- The caller's own board keys: every agent record on this login, canonicalised.
  select coalesce(array_agg(distinct coalesce(m.canonical_agent_id, a.id)::text), '{}'::text[])
    into v_viewer_keys
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
   where a.user_id = v_uid;

  with base as materialized (
    select coalesce(t.agent_id::text, 'name:' || lower(btrim(t.agent_name))) as agent_key,
           t.agent_id, t.agent_name, t.annual_premium, t.posted_date, t.row_key
      from public.mv_production_comp_truth t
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
           sum(b.annual_premium) as ap
      from base b
     where b.posted_date >= p_start and b.posted_date < p_end
     group by b.agent_key, b.agent_id
  ),
  qualified as (
    select w.*,coalesce(mt.month_ap,0) as month_ap
      from window_totals w
      left join month_totals mt on mt.agent_key=w.agent_key
      where w.ap>0
  ),
  first_policy as (
    select b.agent_key, min(b.posted_date) filter (where b.annual_premium>0) as first_on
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
  named as (
    select q.agent_key, q.agent_id, q.deals, q.ap, q.month_ap, fp.first_on, ag.agency,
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
    'as_of', now(),
    'window_start', p_start,
    'window_end', p_end,
    'month_start', v_month_start,
    'month_end', v_month_end,
    'minimum', v_minimum,
    'roster_without_sales', case when v_full then coalesce((
      select jsonb_agg(jsonb_build_object('agent_id',a.id,'name',names.display_name,
        'readable',v_full or public.production_can_read_agent(a.id)) order by names.display_name,a.id)
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id=a.id
      left join public.profiles pr on pr.id=a.profile_id
      cross join lateral (select coalesce(
        case when pr.full_name not like '%@%' then nullif(btrim(pr.full_name),'') end,
        case when a.display_name not like '%@%' then nullif(btrim(a.display_name),'') end
      ) as display_name) names
      where a.user_id is not null and a.status='active'
        and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
        and coalesce(m.canonical_agent_id,a.id)=a.id
        and coalesce(a.account_mode::text,'agent') not in ('recruiter','applicant','va')
        and names.display_name is not null
        and not exists(select 1 from ranked r where r.agent_id=a.id)
    ), '[]'::jsonb) else '[]'::jsonb end,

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
               'deals', coalesce((select sum(w.deals) from window_totals w where w.agent_key = any (v_viewer_keys)), 0))
    ) end,
    'below_bar_ap', case when v_full then 0::numeric end,
    'agency_gap', case when v_full then coalesce((
      select jsonb_agg(jsonb_build_object('agency', g.agency, 'deals', g.deals, 'ap', round(g.ap, 2)) order by g.ap desc)
        from gap g
       where g.ap > 0), '[]'::jsonb)
      else '[]'::jsonb end
  )
  into v_out;

  return v_out;
end;
$function$;
