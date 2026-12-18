-- Sam's Daily Standard card waited about 3.1s per load (31 loads a day). fn_daily_standard read
-- v_production_canonical four times: the 120-day average deal, today/month totals, the licensed
-- agents with no deal in 30 days, and the producer list. Each read of that view costs ~230ms.
-- Read it once (today back 120 days, which covers every window below, plus future-dated rows the
-- old reads also counted) and work out all four from those rows. Same answers as before.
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
  v_day_goal record;
  v_month_ap_goal numeric := v_ap_goal;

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


  select * into v_day_goal from galaxy_operations.agency_daily_production_goal(v_today);
  v_ap_goal := v_day_goal.base_ap + v_day_goal.hire_bonus_ap;
  select count(*) filter (where d::date <= v_today), count(*) filter (where d::date > v_today)
    into v_biz_elapsed, v_biz_remaining
  from generate_series(v_ms, v_me, interval '1 day') d
  where extract(isodow from d) < 6;

  -- The one read of the production view.
  with prod as materialized (
    select v.agent_id, v.posted_date, v.annual_premium, v.origin, v.row_key
    from v_production_canonical v
    where v.posted_date > v_today - 120
  ),
  licensed as materialized (
    select a.id, a.display_name, a.profile_id, coalesce(m.canonical_agent_id, a.id) as canonical_id
    from agents a
    left join v_agent_canonical_map m on m.agent_id = a.id
    where a.status = 'active' and a.license_status = 'licensed'
      and coalesce(a.is_inactive, false) = false and coalesce(a.is_deactivated, false) = false
  )
  select
    (select coalesce(avg(x.annual_premium), 1640) from prod x where x.annual_premium > 0),
    t.ap_today, t.deals_today, t.ap_mtd, t.deals_mtd, t.producers_today, t.producers_30d,
    (select count(*) from licensed l
      where not exists (
        select 1 from prod p
        where p.posted_date > v_today - 30
          and p.agent_id in (l.id, l.canonical_id))),
    (select coalesce(jsonb_agg(row_to_json(r) order by r.deals_today desc, r.ap_mtd desc, r.name), '[]'::jsonb)
     from (
       select l.id as agent_id,
              coalesce(l.display_name, pr.full_name, 'Agent') as name,
              count(v.row_key) filter (where v.posted_date = v_today and v.origin is distinct from 'external_daily_gap') as deals_today,
              count(v.row_key) filter (where v.posted_date > v_today - 7 and v.origin is distinct from 'external_daily_gap') as deals_7d,
              coalesce(sum(v.annual_premium) filter (where v.posted_date >= v_ms), 0) as ap_mtd,
              max(v.posted_date) as last_deal
       from licensed l
       left join profiles pr on pr.id = l.profile_id
       left join prod v
         on v.agent_id in (l.id, l.canonical_id) and v.posted_date > v_today - 30
       group by l.id, l.display_name, pr.full_name
       having count(v.row_key) > 0
       limit 60
     ) r)
    into v_avg, v_ap_today, v_deals_today, v_ap_mtd, v_deals_mtd, v_producers_today, v_producers_30d,
         v_silent_30d, v_producers
  from (
    select coalesce(sum(annual_premium) filter (where posted_date = v_today), 0) as ap_today,
           count(*) filter (where posted_date = v_today and origin is distinct from 'external_daily_gap') as deals_today,
           coalesce(sum(annual_premium) filter (where posted_date >= v_ms), 0) as ap_mtd,
           count(*) filter (where posted_date >= v_ms and origin is distinct from 'external_daily_gap') as deals_mtd,
           count(distinct agent_id) filter (where posted_date = v_today) as producers_today,
           count(distinct agent_id) filter (where posted_date > v_today - 30) as producers_30d
    from prod
    where posted_date > v_today - 30 or posted_date >= v_ms
  ) t;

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

  return jsonb_build_object(
    'today', v_today,
    'label', (select value from system_settings where key = 'goal_standard_label'),
    'goals', jsonb_build_object('ap_per_day', v_ap_goal,
    'base_ap_per_day',v_day_goal.base_ap, 'hire_premium_bonus',v_day_goal.hire_bonus_ap, 'hires_per_day', v_hire_goal, 'deals_per_producer', v_deal_goal),
    'today_actual', jsonb_build_object('ap', v_ap_today, 'deals', v_deals_today, 'hires', v_hires_today,
                                       'producers_hit', v_producers_today),
    'mtd', jsonb_build_object(
      'ap', v_ap_mtd, 'deals', v_deals_mtd, 'hires', v_hires_mtd,
      'biz_days_elapsed', v_biz_elapsed, 'biz_days_remaining', v_biz_remaining, 'days_elapsed', v_days_elapsed,
      'ap_should_be', v_month_ap_goal * v_biz_elapsed,
      'hires_should_be', v_hire_goal * v_days_elapsed,
      'ap_pace_pct', case when v_biz_elapsed > 0 then round(100 * v_ap_mtd / (v_month_ap_goal * v_biz_elapsed)) end,
      'hires_pace_pct', case when v_days_elapsed > 0 then round(100.0 * v_hires_mtd / (v_hire_goal * v_days_elapsed)) end),
    'what_it_takes', jsonb_build_object(
      'avg_deal', round(v_avg),
      'producers_needed', ceil(v_ap_goal / (greatest(v_avg, 1) * greatest(v_deal_goal, 1))),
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
