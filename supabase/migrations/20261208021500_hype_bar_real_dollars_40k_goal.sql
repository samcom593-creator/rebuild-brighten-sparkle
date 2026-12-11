-- Sam 2026-12-07: dashboards must add up. The signed-in hype bar showed posted AP
-- + $10,000 against goal + $10,000, so it never matched Home or the leaderboard.
-- The $10K team bonus stays on public/shareable pages only (Dec 3 rule).
-- Goal: $40,000/day agency AP from Dec 7 (Monday meeting); history keeps $16,000.
CREATE OR REPLACE FUNCTION public.galaxy_hype_bar()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s record;
  today date := (now() at time zone 'America/Phoenix')::date;
  goal numeric;
  mine jsonb;
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then return null; end if;
  select * into s from galaxy_operations.hype_snapshot where id = 1;
  select coalesce(nullif(btrim(value), '')::numeric, 40000) into goal
    from public.system_settings where key = 'hype_bar_goal_daily';
  select jsonb_build_object('ap', c.ap_goal, 'referrals', c.referral_goal, 'hires', c.hire_goal) into mine
    from public.galaxy_daily_checkins c where c.user_id = auth.uid() and c.day = today;
  return jsonb_build_object(
    'progress', round(case when s.day = today then s.posted_ap else 0 end),
    'goal', coalesce(goal, 40000),
    'deals', case when s.day = today then s.deals else 0 end,
    'events', case when s.day = today then s.events else '[]'::jsonb end,
    'mine', mine);
end $function$;

update public.system_settings set value='40000', updated_at=now() where key in ('hype_bar_goal_daily','production_goal_daily');
insert into public.system_settings(key,value) values ('production_goal_daily:2026-12-07','40000')
  on conflict (key) do update set value=excluded.value, updated_at=now();
update public.system_settings set value='Agency daily: $40,000 in posted annual premium and 2 licensed hires. Individual daily: 2 posted deals and 1 licensed hire.', updated_at=now()
  where key='goal_standard_label';
