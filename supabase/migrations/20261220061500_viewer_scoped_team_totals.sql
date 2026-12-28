-- Sam 12-19: "make all insight graph analytics only show their hierarchy production. No one should see agency
-- wide graphs, analytics or production ... even from new recruits, leaderboard etc." The "Team production" total and
-- its daily chart (Home, Leaderboard, live board, daily closer) were the whole agency's posted premium for every
-- teammate. They now answer from the viewer's own hierarchy: the viewer plus everyone under them in the same tree
-- the Home scoreboard uses (fn_hierarchy_first_hops). Only the owner's verified login (is_sam) still gets the agency
-- figure. The result names its scope ('agency' | 'team' | 'self') so the screen can label it.
-- Signatures and return shapes are unchanged, so the web version already serving keeps working.

create or replace function galaxy_operations.viewer_hierarchy_agent_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to ''
as $function$
  with me as (select a.id from public.agents a where a.user_id = auth.uid()),
  canon as (select coalesce(t.canonical_id, m.id) as id from me m left join public.mv_agent_truth t on t.agent_id = m.id),
  roots as (select id from me union select id from canon),
  members as (select h.member as id from public.fn_hierarchy_first_hops(array(select id from roots)) h),
  base as (select id from roots union select id from members)
  select id from base
  union
  select t.agent_id from public.mv_agent_truth t where t.canonical_id in (select id from base)
$function$;

revoke all on function galaxy_operations.viewer_hierarchy_agent_ids() from public, anon, authenticated;

-- team_policy_totals / team_policy_daily restricted to a set of sellers. Same policy de-duplication.
create or replace function galaxy_operations.team_policy_totals_for(p_start date, p_end date, p_agents uuid[])
 returns table(posted_ap numeric, team_deals bigint)
 language sql
 stable
 set search_path to ''
as $function$
  with credits as (
    select regexp_replace(p.row_key,'^shared-deal:','') as source_key,
      case when nullif(trim(p.carrier),'') is not null and length(trim(p.policy_number)) >= 4
        and lower(trim(p.policy_number)) not in ('pending','unknown','none','not available','n/a','0000')
        then lower(trim(p.carrier)) || '|' || lower(trim(p.policy_number)) end as policy_key,
      p.annual_premium, p.origin, p.synced_at
    from public.v_production_canonical p
    where p.posted_date>=p_start and p.posted_date<p_end and p.annual_premium>0
      and p.origin is distinct from 'external_daily_gap'
      and p.agent_id = any(coalesce(p_agents, '{}'::uuid[]))
  ), applications as (
    select source_key, max(policy_key) as policy_key, sum(annual_premium) as ap,
      bool_or(origin='apex_native') as native, max(synced_at) as latest
    from credits group by source_key
  ), policies as (
    select distinct on (coalesce('policy:' || policy_key,'source:' || source_key)) ap
    from applications
    order by coalesce('policy:' || policy_key,'source:' || source_key), native desc, latest desc nulls last, source_key
  )
  select coalesce(round(sum(ap),2),0),count(*) from policies
$function$;

create or replace function galaxy_operations.team_policy_daily_for(p_start date, p_end date, p_agents uuid[])
 returns table(day date, posted_ap numeric, deals bigint)
 language sql
 stable
 set search_path to ''
as $function$
  with credits as (
    select regexp_replace(p.row_key,'^shared-deal:','') as source_key,
      case when nullif(trim(p.carrier),'') is not null and length(trim(p.policy_number)) >= 4
        and lower(trim(p.policy_number)) not in ('pending','unknown','none','not available','n/a','0000')
        then lower(trim(p.carrier)) || '|' || lower(trim(p.policy_number)) end as policy_key,
      p.annual_premium, p.origin, p.synced_at, p.posted_date
    from public.v_production_canonical p
    where p.posted_date>=p_start and p.posted_date<p_end and p.annual_premium>0
      and p.origin is distinct from 'external_daily_gap'
      and p.agent_id = any(coalesce(p_agents, '{}'::uuid[]))
  ), applications as (
    select source_key, max(policy_key) as policy_key, sum(annual_premium) as ap,
      bool_or(origin='apex_native') as native, max(synced_at) as latest, min(posted_date) as first_day
    from credits group by source_key
  ), policies as (
    select distinct on (coalesce('policy:' || policy_key,'source:' || source_key)) ap, first_day
    from applications
    order by coalesce('policy:' || policy_key,'source:' || source_key), native desc, latest desc nulls last, source_key
  )
  select first_day, round(sum(ap),2), count(*) from policies group by first_day order by first_day
$function$;

revoke all on function galaxy_operations.team_policy_totals_for(date, date, uuid[]) from public, anon, authenticated;
revoke all on function galaxy_operations.team_policy_daily_for(date, date, uuid[]) from public, anon, authenticated;

create or replace function public.galaxy_recognition_total(p_start date, p_end date, p_true boolean default false)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare totals record; v_owner boolean := public.is_sam() is true; v_ids uuid[];
begin
  if auth.uid() is null or (case when p_true then v_owner is not true
    else (public.leaderboard_viewer_is_teammate() or v_owner) is not true end) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>3660 then
    raise exception 'Invalid reporting window' using errcode='22023';
  end if;
  if v_owner then
    select * into totals from galaxy_operations.team_policy_totals(p_start,p_end);
    return jsonb_build_object(
      'amount',case when p_true then totals.posted_ap else totals.posted_ap+10000 end,
      'deals',totals.team_deals,
      'scope','agency');
  end if;
  v_ids := array(select galaxy_operations.viewer_hierarchy_agent_ids());
  select * into totals from galaxy_operations.team_policy_totals_for(p_start,p_end,v_ids);
  return jsonb_build_object(
    'amount',totals.posted_ap,
    'deals',totals.team_deals,
    'scope',case when exists (select 1 from public.fn_hierarchy_first_hops(
        array(select a.id from public.agents a where a.user_id = auth.uid())))
      then 'team' else 'self' end);
end $function$;

create or replace function public.galaxy_team_daily(p_start date, p_end date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
begin
  if auth.uid() is null or (public.leaderboard_viewer_is_teammate() or public.is_sam()) is not true then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>400 then
    raise exception 'Invalid reporting window' using errcode='22023';
  end if;
  if public.is_sam() is true then
    return coalesce((select jsonb_agg(jsonb_build_object('day',d.day,'ap',d.posted_ap,'deals',d.deals) order by d.day)
      from galaxy_operations.team_policy_daily(p_start,p_end) d), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('day',d.day,'ap',d.posted_ap,'deals',d.deals) order by d.day)
    from galaxy_operations.team_policy_daily_for(p_start,p_end,array(select galaxy_operations.viewer_hierarchy_agent_ids())) d), '[]'::jsonb);
end $function$;

-- Sam 12-19, same order, widened: "ensure the entire site never shows any holes ... nothing anywhere can hurt the
-- agency such as showing agency wide downwards trends." A probe that called every production function and read
-- every premium table as two real agents (one with no team, one with 16 under him) found five more places where an
-- agent's own login received the whole agency's numbers. Each is closed below. The owner's verified login
-- (is_sam) keeps every agency figure exactly as before.

-- 1. The strip at the top of every signed-in page ("Team $X / $40K today") was the agency's posted premium plus
--    10,000 against the agency goal, for everyone. Agents keep the live win names and their own goals; the agency
--    meter (progress, goal, deal count) is sent only to the owner. The page hides the meter when goal is null.
create or replace function public.galaxy_hype_bar()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  s record;
  today date := (now() at time zone 'America/Phoenix')::date;
  goal numeric;
  mine jsonb;
  v_owner boolean := public.is_sam() is true;
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then return null; end if;
  select * into s from galaxy_operations.hype_snapshot where id = 1;
  select coalesce(nullif(btrim(value), '')::numeric, 40000) into goal
    from public.system_settings where key = 'hype_bar_goal_daily';
  select jsonb_build_object('ap', c.ap_goal, 'referrals', c.referral_goal, 'hires', c.hire_goal) into mine
    from public.galaxy_daily_checkins c where c.user_id = auth.uid() and c.day = today;
  return jsonb_build_object(
    'progress', case when v_owner then round(case when s.day = today then s.posted_ap else 0 end) + 10000 end,
    'goal', case when v_owner then coalesce(goal, 40000) end,
    'deals', case when v_owner then (case when s.day = today then s.deals else 0 end) end,
    'events', case when s.day = today then s.events else '[]'::jsonb end,
    'mine', mine,
    'scope', case when v_owner then 'agency' else 'self' end);
end $function$;

-- 2. galaxy_pulse returned a 14-day agency production series with no gate at all. No screen reads it; it is
--    the owner's only.
create or replace function public.galaxy_pulse()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare v_today date := (now() at time zone 'America/New_York')::date; v_goal numeric; v_days jsonb; v_today_ap numeric; v_yday_ap numeric; v_best numeric; v_best_day date; v_streak int := 0; v_avg numeric; r record;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'error', 'Sign in.'); end if;
  if public.is_sam() is not true then return jsonb_build_object('ok', false, 'error', 'Owner only.'); end if;
  v_goal := coalesce((select nullif(btrim(value), '')::numeric from public.system_settings where key = 'hype_bar_goal_daily' limit 1), 30000);
  with d as (
    select gs::date as day from generate_series(v_today - 13, v_today, interval '1 day') gs
  ), ap as (
    select p.posted_date::date as day, sum(p.annual_premium) as ap, count(*) as deals
    from public.v_production_canonical p
    where p.posted_date >= v_today - 13 and p.posted_date <= v_today
    group by 1
  )
  select jsonb_agg(jsonb_build_object('d', d.day, 'ap', round(coalesce(ap.ap, 0), 2), 'deals', coalesce(ap.deals, 0), 'wd', extract(isodow from d.day) < 6) order by d.day)
    into v_days from d left join ap on ap.day = d.day;
  select coalesce((e->>'ap')::numeric, 0) into v_today_ap from jsonb_array_elements(v_days) e where (e->>'d')::date = v_today;
  select coalesce((e->>'ap')::numeric, 0) into v_yday_ap from jsonb_array_elements(v_days) e where (e->>'d')::date = v_today - 1;
  select (e->>'ap')::numeric, (e->>'d')::date into v_best, v_best_day from jsonb_array_elements(v_days) e where (e->>'d')::date < v_today order by (e->>'ap')::numeric desc limit 1;
  select coalesce(avg((e->>'ap')::numeric), 0) into v_avg from jsonb_array_elements(v_days) e where (e->>'d')::date < v_today and (e->>'wd')::boolean;
  for r in select (e->>'d')::date as d, (e->>'ap')::numeric as ap from jsonb_array_elements(v_days) e where (e->>'d')::date < v_today order by (e->>'d')::date desc loop
    if r.ap >= v_goal then v_streak := v_streak + 1; else exit; end if;
  end loop;
  return jsonb_build_object('ok', true, 'today', v_today, 'goal', v_goal, 'days', v_days,
    'today_ap', round(v_today_ap, 2), 'yesterday_ap', round(v_yday_ap, 2), 'best_ap', round(coalesce(v_best, 0), 2), 'best_day', v_best_day,
    'weekday_avg_ap', round(v_avg, 2), 'goal_streak_days', v_streak);
end $function$;

-- 3. The daily top-producer pop-up carried the agency's whole day (team_total = agency posted premium + 10,000,
--    team_deals = agency deals) to every agent. Agents keep the ranked winners; the agency headline is the owner's.
create or replace function public.get_daily_production_spotlight()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
 set statement_timeout to '5s'
as $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_day date;
  v_snapshot jsonb;
  v_team_ap numeric;
  v_team_deals bigint;
  v_owner boolean := public.is_sam() is true;
begin
  if auth.uid() is null then raise exception 'Sign in to see the production spotlight' using errcode = '42501'; end if;
  select max(posted_date) into v_day
  from public.v_production_canonical
  where posted_date >= v_today - 7 and posted_date < v_today
    and annual_premium > 0 and agent_id is not null and origin is distinct from 'external_daily_gap';
  if v_day is null then return null; end if;
  v_snapshot := galaxy_operations.production_recognition_report(v_day, false, case when public.leaderboard_viewer_is_teammate() then null else 1 end);
  if jsonb_array_length(v_snapshot->'producers') = 0 then return null; end if;
  if v_owner then
    select t.posted_ap + 10000, t.team_deals into v_team_ap, v_team_deals
      from galaxy_operations.team_policy_totals(v_day, v_day + 1) t;
  end if;
  return jsonb_build_object('show_on',v_today,'day',v_day,'producer',v_snapshot->'producers'->0,
    'leaders', (select jsonb_agg(item - 'photo_url' order by ord) from jsonb_array_elements(v_snapshot->'producers') with ordinality as r(item,ord)),
    'team_total', v_team_ap,
    'team_deals', v_team_deals);
end;
$function$;

-- 4. data_quality_audit had no gate: any agent could read agency-wide operating counts (applications stuck,
--    uncontacted, leads never dialed, error totals). Owner and full-book readers only; backend callers keep it.
create or replace function public.data_quality_audit()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'auth'
as $function$
DECLARE v_result jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND public.api_is_full_reader() IS NOT TRUE THEN
    RAISE EXCEPTION 'admin only' USING errcode = '42501';
  END IF;
  SELECT jsonb_build_object(
    'as_of', NOW(),
    'integrity', jsonb_build_object(
      'phantom_hiring_managers', (SELECT COUNT(*)::int FROM public.applications a LEFT JOIN auth.users u ON u.id=a.hiring_manager_user_id WHERE a.hiring_manager_user_id IS NOT NULL AND u.id IS NULL),
      'orphan_agent_user_ids', (SELECT COUNT(*)::int FROM public.agents a LEFT JOIN auth.users u ON u.id=a.user_id WHERE a.user_id IS NOT NULL AND u.id IS NULL),
      'orphan_aged_leads_agent', (SELECT COUNT(*)::int FROM public.aged_leads al LEFT JOIN public.agents ag ON ag.id=al.assigned_agent_id WHERE al.assigned_agent_id IS NOT NULL AND ag.id IS NULL),
      'applications_no_assigned_agent', (SELECT COUNT(*)::int FROM public.applications WHERE assigned_agent_id IS NULL AND status::text NOT IN ('rejected','approved') AND terminated_at IS NULL),
      'applications_no_hiring_manager', (SELECT COUNT(*)::int FROM public.applications WHERE hiring_manager_user_id IS NULL AND status::text NOT IN ('rejected','approved') AND terminated_at IS NULL),
      'applications_no_email_or_phone', (SELECT COUNT(*)::int FROM public.applications WHERE (email IS NULL OR email='') AND (phone IS NULL OR phone='')),
      'duplicate_applications_unflagged', (SELECT COUNT(*)::int FROM (SELECT lower(email) e, COUNT(*) c FROM public.applications WHERE email IS NOT NULL AND is_duplicate IS NOT TRUE GROUP BY 1 HAVING COUNT(*) > 1) z),
      'agents_no_display_name', (SELECT COUNT(*)::int FROM public.agents WHERE display_name IS NULL AND is_deactivated IS NOT TRUE),
      'agents_no_agent_code', (SELECT COUNT(*)::int FROM public.agents WHERE agent_code IS NULL AND is_deactivated IS NOT TRUE),
      'deals_no_posted_at', (SELECT COUNT(*)::int FROM public.deals WHERE posted_at IS NULL),
      'deals_no_commission_cents', (SELECT COUNT(*)::int FROM public.deals WHERE commission_cents IS NULL OR commission_cents=0)
    ),
    'sync_health', jsonb_build_object(
      'agentlink_leads_total', (SELECT COUNT(*)::int FROM public.agentlink_leads),
      'agentlink_appts_total', (SELECT COUNT(*)::int FROM public.agentlink_appointments),
      'agentlink_comms_total', (SELECT COUNT(*)::int FROM public.agentlink_commissions),
      'insuracloud_policies_total', (SELECT COUNT(*)::int FROM public.insuracloud_policies),
      'seminar_registrations_total', (SELECT COUNT(*)::int FROM public.seminar_registrations),
      'agent_metrics_total', (SELECT COUNT(*)::int FROM public.agent_metrics),
      'last_agentlink_sync', (SELECT MAX(started_at) FROM public.agentlink_sync_log),
      'last_insuracloud_sync', (SELECT MAX(created_at) FROM public.insuracloud_sync_log)
    ),
    'pipeline_health', jsonb_build_object(
      'apps_stuck_new_7d', (SELECT COUNT(*)::int FROM public.applications WHERE status::text='new' AND created_at < NOW() - INTERVAL '7 days'),
      'apps_uncontacted_24h', (SELECT COUNT(*)::int FROM public.applications WHERE last_contacted_at IS NULL AND created_at < NOW() - INTERVAL '24 hours' AND status::text NOT IN ('approved','rejected')),
      'ica_paid_not_onboarding', (SELECT COUNT(*)::int FROM public.applications WHERE ica_paid=true AND status::text NOT IN ('contracting','approved','onboarding','producing')),
      'aged_leads_never_dialed', (SELECT COUNT(*)::int FROM public.aged_leads WHERE last_dialed_at IS NULL),
      'partial_apps_30min_old', (SELECT COUNT(*)::int FROM public.partial_applications WHERE created_at < NOW() - INTERVAL '30 minutes' AND recovered_at IS NULL),
      'unread_notifications', (SELECT COUNT(*)::int FROM public.notifications WHERE read IS NOT TRUE)
    ),
    'recent_errors', jsonb_build_object(
      'error_logs_24h', (SELECT COUNT(*)::int FROM public.error_logs WHERE created_at > NOW() - INTERVAL '24 hours'),
      'function_errors_24h', (SELECT COUNT(*)::int FROM public.function_errors WHERE created_at > NOW() - INTERVAL '24 hours'),
      'bot_alerts_24h', (SELECT COUNT(*)::int FROM public.bot_alerts WHERE created_at > NOW() - INTERVAL '24 hours')
    )
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

-- 5. Every agent could read every producer's monthly leaderboard snapshot (541 rows, 19 producers) and every
--    producer's book placement (v_agent_placement: a postgres-owned view that skipped the book's row security,
--    39 producers). Rows are now limited to what the viewer may already read: their own, their downline's, or
--    the full book for full readers. Backend roles are unaffected.
drop policy if exists lbs_read on public.leaderboard_snapshots;
create policy lbs_read on public.leaderboard_snapshots
  for select to authenticated
  using (public.production_can_read_agent(agent_id));

create or replace view public.v_agent_placement as
 WITH b AS (
         SELECT agentlink_book.agent_id,
                CASE
                    WHEN agentlink_book.status = ANY (ARRAY['Active'::text, 'Approved'::text, 'Issued'::text]) THEN 'placing'::text
                    WHEN agentlink_book.status = ANY (ARRAY['Lapsed'::text, 'Lapse Pending'::text, 'Declined'::text, 'Withdrawn'::text, 'Not Taken'::text, 'Cancelled'::text]) THEN 'falling'::text
                    WHEN agentlink_book.status = ANY (ARRAY['Pending'::text, 'In Review'::text]) THEN 'progress'::text
                    ELSE 'unknown'::text
                END AS bucket,
            COALESCE(agentlink_book.annual_premium, 0::numeric) AS alp
           FROM agentlink_book
          WHERE agentlink_book.agent_id IS NOT NULL
            AND (current_user NOT IN ('anon', 'authenticated') OR public.production_can_read_agent(agentlink_book.agent_id))
        )
 SELECT agent_id,
    count(*)::integer AS policies,
    round(sum(alp)) AS total_alp,
    count(*) FILTER (WHERE bucket = 'placing'::text)::integer AS placing_n,
    round(sum(alp) FILTER (WHERE bucket = 'placing'::text)) AS placing_alp,
    count(*) FILTER (WHERE bucket = 'falling'::text)::integer AS falling_n,
    round(sum(alp) FILTER (WHERE bucket = 'falling'::text)) AS falling_alp,
    count(*) FILTER (WHERE bucket = 'progress'::text)::integer AS progress_n,
    round(sum(alp) FILTER (WHERE bucket = 'progress'::text)) AS progress_alp,
    count(*) FILTER (WHERE bucket = 'unknown'::text)::integer AS unknown_n,
    round(sum(alp) FILTER (WHERE bucket = 'unknown'::text)) AS unknown_alp,
    round(100.0 * sum(alp) FILTER (WHERE bucket = 'placing'::text) / NULLIF(sum(alp) FILTER (WHERE bucket = ANY (ARRAY['placing'::text, 'falling'::text, 'progress'::text])), 0::numeric))::integer AS placing_pct,
    round(100.0 * sum(alp) FILTER (WHERE bucket = 'falling'::text) / NULLIF(sum(alp) FILTER (WHERE bucket = ANY (ARRAY['placing'::text, 'falling'::text, 'progress'::text])), 0::numeric))::integer AS falling_pct
   FROM b
  GROUP BY agent_id;

revoke all on public.v_agent_placement from anon;
