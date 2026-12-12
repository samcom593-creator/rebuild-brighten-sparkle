-- Dec 8 2026 (Sam): "gamify the analytics... a graph that's going up or down, highly volatile, dopamine for success."
-- galaxy_pulse(): the agency's last 14 selling days of written AP (v_production_canonical, posted_date in ET),
-- today vs yesterday, the best day in the window, the weekday average and the goal streak. Agency totals only (the
-- hype bar already shows them to every signed-in agent); no per-person dollars. Applied live 2026-12-08 15:21 UTC.
create or replace function public.galaxy_pulse()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'America/New_York')::date; v_goal numeric; v_days jsonb; v_today_ap numeric; v_yday_ap numeric; v_best numeric; v_best_day date; v_streak int := 0; v_avg numeric; r record;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'error', 'Sign in.'); end if;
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
end $$;
revoke all on function public.galaxy_pulse() from public, anon;
grant execute on function public.galaxy_pulse() to authenticated, service_role;
