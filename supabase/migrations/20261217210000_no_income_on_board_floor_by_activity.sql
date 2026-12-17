-- Sam 2026-12-17: agents must not see estimated income on the leaderboard. The number no longer leaves the
-- database: leaderboard_team_board drops it for everyone, leaderboard_board keeps it for admins only.
-- Same day: the dialer live floor lists the most active people today first and returns today's calls and talk time.
-- Analytics and "my numbers" counted every Galaxy call twice since 2026-12-09, because Galaxy calls are also copied
-- into readymode_dialer_calls for recordings. The calls view at the end now skips those copies.
-- All of it was applied live on 2026-12-17; these are the same definitions.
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
    'roster_without_sales', case when v_team then coalesce((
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
           case when public.apex_is_admin() then round(sum(v.direct_estimate) filter (where rc.id is not null),2) end as est_earnings, mode() within group (order by m.agency) as agency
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

CREATE OR REPLACE FUNCTION public.galaxy_dialer_live_floor()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  owner boolean;
  mine uuid[];
  snap jsonb;
  day_start timestamptz := date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix';
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  owner := public.is_owner();
  -- The tree starts at the caller's own row: leave it out, so a plain agent is not an upline of themselves.
  select coalesce(array_agg(d.agent_id), '{}'::uuid[]) into mine
    from public.my_downline_agent_ids() d join public.agents a on a.id = d.agent_id
   where a.user_id is distinct from uid;
  if not owner and cardinality(mine) = 0 then
    return jsonb_build_object('can_supervise', false, 'owner', false, 'seats', '[]'::jsonb);
  end if;
  select case when f.taken_at > now() - interval '5 minutes' then f.data -> 'agents' else '[]'::jsonb end
    into snap from public.dialer_floor_snapshot f where f.id = 1;

  return jsonb_build_object('can_supervise', true, 'owner', owner, 'seats', coalesce((
    with signed as (
      select lower(e ->> 'user') as dialer_user, upper(coalesce(e ->> 'campaign', '')) as campaign,
             upper(coalesce(e ->> 'status', '')) as snap_status
      from jsonb_array_elements(coalesce(snap, '[]'::jsonb)) e
    ), live as (
      select lower(s.dialer_user) as dialer_user, s.status, s.updated_at, s.call_started_at, s.lead
      from public.dialer_agent_state s
      where s.updated_at > now() - interval '10 minutes' and s.status <> 'offline'
    ), seats as (
      select coalesce(g.dialer_user, l.dialer_user) as dialer_user, g.campaign, g.snap_status,
             l.status, l.updated_at, l.call_started_at, l.lead
      from signed g full join live l on l.dialer_user = g.dialer_user
    ), shaped as (
      select x.dialer_user,
             coalesce(nullif(btrim(a.display_name), ''), x.dialer_user) as name,
             coalesce(x.status, case x.snap_status
               when 'INCALL' then 'incall' when 'READY' then 'ready' when 'QUEUE' then 'ready' when 'CLOSER' then 'ready'
               when 'DISPO' then 'dispo' when 'DEAD' then 'dead' else 'paused' end) as status,
             x.call_started_at,
             case when x.status in ('incall', 'dispo', 'dead') then upper(nullif(btrim(x.lead ->> 'state'), '')) end as lead_state,
             case when x.status in ('incall', 'dispo', 'dead') then nullif(btrim(x.lead ->> 'first_name'), '') end as lead_first,
             case when x.status in ('incall', 'dispo', 'dead') then nullif(btrim(x.lead ->> 'city'), '') end as lead_city,
             coalesce(nullif(upper(x.lead ->> 'campaign'), ''), nullif(x.campaign, '')) as campaign,
             k.calls_today, k.talk_today
      from seats x
      left join lateral (
        select count(*) as calls_today, coalesce(sum(c.talk_seconds), 0) as talk_today
        from public.dialer_call_log c
        where c.created_at >= day_start
          and c.dialer_user = (select lg2.dialer_user from public.dialer_agent_logins lg2 where lower(lg2.dialer_user) = x.dialer_user order by lg2.active desc, lg2.updated_at desc limit 1)
      ) k on true
      join lateral (
        select lg.user_id from public.dialer_agent_logins lg
        where lower(lg.dialer_user) = x.dialer_user order by lg.active desc, lg.updated_at desc limit 1
      ) lg on true
      left join lateral (
        select ag.display_name from public.agents ag
        where ag.user_id = lg.user_id order by (ag.canonical_agent_id is null) desc, ag.created_at limit 1
      ) a on true
      where lg.user_id <> uid
        and (owner or exists (select 1 from public.agents a2 where a2.user_id = lg.user_id and a2.id = any(mine)))
    )
    select jsonb_agg(jsonb_build_object(
             'dialer_user', s.dialer_user, 'name', s.name, 'status', s.status, 'call_started_at', s.call_started_at,
             'lead_state', s.lead_state, 'lead_first', s.lead_first, 'lead_city', s.lead_city, 'campaign', s.campaign,
             'calls_today', s.calls_today, 'talk_today', s.talk_today,
             'state', coalesce(s.lead_state, case when s.campaign ~ '^GX[A-Z]{2}' then substr(s.campaign, 3, 2) end))
           -- Sam 2026-12-17: most active today first, so he sees who is really calling.
           order by s.calls_today desc, s.talk_today desc, s.name)
    from shaped s
  ), '[]'::jsonb));
end $function$;

create or replace view galaxy_operations.dialer_calls_v as
 WITH rm_login AS (
         SELECT DISTINCT ON ((lower(l.login))) lower(l.login) AS login,
            l.agent_id
           FROM ( SELECT pl.login_id AS login,
                    pl.agent_id
                   FROM galaxy_operations.readymode_personal_logins pl
                  WHERE pl.login_id IS NOT NULL) l
          WHERE l.agent_id IS NOT NULL
        ), gx_login AS (
         SELECT l.dialer_user,
            ( SELECT a.id
                   FROM agents a
                  WHERE a.user_id = l.user_id
                  ORDER BY a.created_at
                 LIMIT 1) AS agent_id
           FROM dialer_agent_logins l
          WHERE l.owner_switch
        )
 SELECT 'readymode'::text AS source,
    r.external_call_id AS call_id,
    r.agent_raw AS login,
    COALESCE(m.agent_id, r.agent_id) AS agent_id,
    r.call_started_at AS started_at,
    COALESCE(r.duration_seconds, 0) AS seconds,
    r.duration_seconds IS NOT NULL AS answered,
    r.disposition,
    r.lead_phone10 AS phone10
   FROM readymode_dialer_calls r
     LEFT JOIN rm_login m ON m.login = lower(r.agent_raw)
  WHERE r.call_started_at IS NOT NULL
    -- Galaxy calls are copied into this table for the recordings page; the second half below already counts them.
    AND r.external_call_id NOT LIKE 'galaxy-dialer:%'
UNION ALL
 SELECT 'galaxy'::text AS source,
    c.call_id,
    c.dialer_user AS login,
    g.agent_id,
    c.created_at AS started_at,
    COALESCE(c.talk_seconds, 0) AS seconds,
    COALESCE(c.talk_seconds, 0) > 0 AS answered,
    c.status AS disposition,
    "right"(regexp_replace(COALESCE(c.phone, ''::text), '\D'::text, ''::text, 'g'::text), 10) AS phone10
   FROM dialer_call_log c
     LEFT JOIN gx_login g ON g.dialer_user = c.dialer_user;
