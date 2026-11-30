-- MP-DAILY-STANDARD (Sam, 2026-11-29): "minimum of 2 licensed hires every day, $14,000 production
-- a day, every producer at least 1 deal a day. Show me how many people should be in the dashboard,
-- in the meetings, and how to get everyone to hit their markers."
--
-- Goals live in system_settings (hire_goal_daily, production_goal_daily, producer_deal_goal_daily),
-- never in code. Production truth = v_production_canonical (agentlink_book is retired). A "licensed
-- hire" is a new agent row with license_status = 'licensed' whose origin is not 'import' (imports are
-- historical backfills, not hires). Business days = Mon..Fri in America/Phoenix.

create or replace function public.fn_daily_standard()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_ms date := date_trunc('month', (now() at time zone 'America/Phoenix'))::date;
  v_me date := (date_trunc('month', (now() at time zone 'America/Phoenix')) + interval '1 month - 1 day')::date;
  v_ap_goal numeric := coalesce((select value::numeric from system_settings where key = 'production_goal_daily'), 14000);
  v_hire_goal int := coalesce((select value::int from system_settings where key = 'hire_goal_daily'), 2);
  v_deal_goal int := coalesce((select value::int from system_settings where key = 'producer_deal_goal_daily'), 1);
  v_biz_elapsed int;
  v_biz_remaining int;
  v_days_elapsed int := (v_today - v_ms) + 1;
  v_avg numeric;
  v_ap_today numeric; v_deals_today int; v_hires_today int;
  v_ap_mtd numeric; v_deals_mtd int; v_hires_mtd int;
  v_producers_today int; v_producers_30d int; v_active_lic int; v_silent_30d int;
  v_apps_30d int; v_interviews_30d int; v_hires_30d int;
  v_interviews_today int; v_interviews_tomorrow int; v_meeting_due int;
  v_producers jsonb;
begin
  if not (public.is_sam() or public.apex_is_admin()) then
    return jsonb_build_object('error', 'forbidden');
  end if;

  select count(*) filter (where d::date <= v_today), count(*) filter (where d::date > v_today)
    into v_biz_elapsed, v_biz_remaining
  from generate_series(v_ms, v_me, interval '1 day') d
  where extract(isodow from d) < 6;

  select coalesce(avg(annual_premium), 1640) into v_avg
  from v_production_canonical
  where posted_date > v_today - 120 and annual_premium > 0;

  select coalesce(sum(annual_premium) filter (where posted_date = v_today), 0),
         count(*) filter (where posted_date = v_today),
         coalesce(sum(annual_premium) filter (where posted_date >= v_ms), 0),
         count(*) filter (where posted_date >= v_ms),
         count(distinct agent_id) filter (where posted_date = v_today),
         count(distinct agent_id) filter (where posted_date > v_today - 30)
    into v_ap_today, v_deals_today, v_ap_mtd, v_deals_mtd, v_producers_today, v_producers_30d
  from v_production_canonical
  where posted_date > v_today - 30 or posted_date >= v_ms;

  select count(*) filter (where (created_at at time zone 'America/Phoenix')::date = v_today),
         count(*) filter (where (created_at at time zone 'America/Phoenix')::date >= v_ms),
         count(*) filter (where created_at > now() - interval '30 days')
    into v_hires_today, v_hires_mtd, v_hires_30d
  from agents
  where license_status = 'licensed' and coalesce(origin, '') <> 'import';

  select count(*) into v_active_lic
  from agents
  where status = 'active' and license_status = 'licensed'
    and coalesce(is_inactive, false) = false and coalesce(is_deactivated, false) = false;

  select count(*) into v_silent_30d
  from agents a
  left join v_agent_canonical_map m on m.agent_id = a.id
  where a.status = 'active' and a.license_status = 'licensed'
    and coalesce(a.is_inactive, false) = false and coalesce(a.is_deactivated, false) = false
    and not exists (
      select 1 from v_production_canonical p
      where p.posted_date > v_today - 30
        and p.agent_id in (a.id, coalesce(m.canonical_agent_id, a.id)));

  select count(*) into v_apps_30d from applications where created_at > now() - interval '30 days';

  select count(*) filter (where scheduled_at > now() - interval '30 days' and scheduled_at <= now()),
         count(*) filter (where (scheduled_at at time zone 'America/Phoenix')::date = v_today),
         count(*) filter (where (scheduled_at at time zone 'America/Phoenix')::date = v_today + 1)
    into v_interviews_30d, v_interviews_today, v_interviews_tomorrow
  from interview_events
  where canceled_at is null and coalesce(is_backfill_duplicate, false) = false;

  select count(*) into v_meeting_due
  from agents
  where status = 'active' and created_at > now() - interval '45 days'
    and coalesce(is_inactive, false) = false and coalesce(is_deactivated, false) = false
    and coalesce(origin, '') <> 'import';

  select coalesce(jsonb_agg(row_to_json(r) order by r.deals_today desc, r.ap_mtd desc, r.name), '[]'::jsonb)
    into v_producers
  from (
    select a.id as agent_id,
           coalesce(a.display_name, p.full_name, 'Agent') as name,
           count(v.row_key) filter (where v.posted_date = v_today) as deals_today,
           count(v.row_key) filter (where v.posted_date > v_today - 7) as deals_7d,
           coalesce(sum(v.annual_premium) filter (where v.posted_date >= v_ms), 0) as ap_mtd,
           max(v.posted_date) as last_deal
    from agents a
    left join profiles p on p.id = a.profile_id
    left join v_agent_canonical_map m on m.agent_id = a.id
    left join v_production_canonical v
      on v.agent_id in (a.id, coalesce(m.canonical_agent_id, a.id)) and v.posted_date > v_today - 30
    where a.status = 'active' and a.license_status = 'licensed'
      and coalesce(a.is_inactive, false) = false and coalesce(a.is_deactivated, false) = false
    group by a.id, a.display_name, p.full_name
    having count(v.row_key) > 0
    limit 60
  ) r;

  return jsonb_build_object(
    'today', v_today,
    'label', (select value from system_settings where key = 'goal_standard_label'),
    'goals', jsonb_build_object('ap_per_day', v_ap_goal, 'hires_per_day', v_hire_goal, 'deals_per_producer', v_deal_goal),
    'today_actual', jsonb_build_object('ap', v_ap_today, 'deals', v_deals_today, 'hires', v_hires_today,
                                       'producers_hit', v_producers_today),
    'mtd', jsonb_build_object(
      'ap', v_ap_mtd, 'deals', v_deals_mtd, 'hires', v_hires_mtd,
      'biz_days_elapsed', v_biz_elapsed, 'biz_days_remaining', v_biz_remaining, 'days_elapsed', v_days_elapsed,
      'ap_should_be', v_ap_goal * v_biz_elapsed,
      'hires_should_be', v_hire_goal * v_days_elapsed,
      'ap_pace_pct', case when v_biz_elapsed > 0 then round(100 * v_ap_mtd / (v_ap_goal * v_biz_elapsed)) end,
      'hires_pace_pct', case when v_days_elapsed > 0 then round(100.0 * v_hires_mtd / (v_hire_goal * v_days_elapsed)) end),
    'what_it_takes', jsonb_build_object(
      'avg_deal', round(v_avg),
      'producers_needed', ceil(v_ap_goal / greatest(v_avg, 1)),
      'producers_30d', v_producers_30d,
      'active_licensed', v_active_lic,
      'silent_licensed_30d', v_silent_30d,
      'apps_30d', v_apps_30d, 'interviews_30d', v_interviews_30d, 'hires_30d', v_hires_30d,
      'interviews_per_day_needed', case when v_hires_30d > 0 then ceil(v_hire_goal * v_interviews_30d::numeric / v_hires_30d) end,
      'apps_per_day_needed', case when v_hires_30d > 0 then ceil(v_hire_goal * v_apps_30d::numeric / v_hires_30d) end,
      'interviews_today', v_interviews_today, 'interviews_tomorrow', v_interviews_tomorrow,
      'meeting_due', v_meeting_due),
    'producers', v_producers);
end;
$$;

-- One agent's own slice: today's deals against the 1-a-day standard, this week, and the streak.
create or replace function public.fn_my_daily_standard()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_goal int := coalesce((select value::int from system_settings where key = 'producer_deal_goal_daily'), 1);
  v_agent uuid;
  v_canon uuid;
  v_deals_today int; v_deals_7d int; v_ap_today numeric; v_streak int := 0; v_d date;
begin
  select a.id into v_agent from agents a where a.user_id = auth.uid() limit 1;
  if v_agent is null then
    select a.id into v_agent from agents a join profiles p on p.id = a.profile_id where p.user_id = auth.uid() limit 1;
  end if;
  if v_agent is null then return jsonb_build_object('has_agent', false); end if;
  select coalesce(m.canonical_agent_id, v_agent) into v_canon from v_agent_canonical_map m where m.agent_id = v_agent;
  v_canon := coalesce(v_canon, v_agent);

  select count(*) filter (where posted_date = v_today),
         count(*) filter (where posted_date > v_today - 7),
         coalesce(sum(annual_premium) filter (where posted_date = v_today), 0)
    into v_deals_today, v_deals_7d, v_ap_today
  from v_production_canonical where agent_id in (v_agent, v_canon) and posted_date > v_today - 7;

  -- Streak: consecutive calendar days with >= goal deals, ending today (or yesterday while today is
  -- still open). Agents sell on weekends, so weekends count.
  v_d := v_today;
  if v_deals_today < v_goal then v_d := v_today - 1; end if;
  while v_streak < 90 and (select count(*) from v_production_canonical where agent_id in (v_agent, v_canon) and posted_date = v_d) >= v_goal loop
    v_streak := v_streak + 1;
    v_d := v_d - 1;
  end loop;

  return jsonb_build_object('has_agent', true, 'today', v_today, 'goal', v_goal,
    'deals_today', v_deals_today, 'ap_today', v_ap_today, 'deals_7d', v_deals_7d,
    'hit', v_deals_today >= v_goal, 'streak', v_streak);
end;
$$;

revoke all on function public.fn_daily_standard() from public, anon;
revoke all on function public.fn_my_daily_standard() from public, anon;
grant execute on function public.fn_daily_standard() to authenticated;
grant execute on function public.fn_my_daily_standard() to authenticated;
