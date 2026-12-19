-- Agent morning rhythm (Sam 2026-12-18 directive 8: biggest first week, show up every morning).
--
-- Measured 2026-12-19 before this change:
--   * 114 active agent logins; galaxy_operations.checkin_agent() admitted 22 of them, because it
--     required a credited sale (v_production_canonical.annual_premium > 0). The other 92
--     (53 licensed without a sale yet, 39 unlicensed) could never check in. 18 check-ins in 14 days
--     from 5 people.
--   * Unlicensed hires were asked for "states you are licensed in" and an AP goal they cannot write.
--
-- This migration:
--   1. checkin_agent(): every active agent login checks in. Only licensed agents are asked for
--      license states (has_states is true for unlicensed, so the dialog never asks them).
--   2. galaxy_daily_checkins.study_goal: unlicensed agents set study minutes instead of AP.
--   3. galaxy_submit_checkin() gains p_study (default null). The 4-argument version is replaced,
--      so a cached client that still sends four named arguments keeps working.
--   4. galaxy_checkin_today() also returns what the agent Home "Today" card needs: licensed,
--      streak (consecutive weekday check-ins, weekends never break it), hire_day (first 14 days
--      only), prompt (notification_prefs.morning_huddle, the Settings toggle's consumer) and the
--      huddle / weekend links read from system_settings.
--   5. galaxy_hype_bar(): 'mine' carries study minutes too (same body as live otherwise).
--
-- No row is written, deleted or sent by this migration.

alter table public.galaxy_daily_checkins add column if not exists study_goal integer;
comment on column public.galaxy_daily_checkins.study_goal is
  'Unlicensed agents: minutes of state-exam study planned for the day. Null for licensed check-ins.';

-- 1. Who checks in: every active agent login (was: only agents with a credited sale).
create or replace function galaxy_operations.checkin_agent(p_user uuid)
returns table (agent_id uuid, first_name text, has_states boolean)
language sql
stable
security definer
set search_path to ''
as $$
  select a.id, split_part(btrim(a.display_name), ' ', 1),
         -- Only a licensed agent has license states to give; never ask an unlicensed hire.
         coalesce(array_length(a.license_states, 1), 0) > 0
           or coalesce(a.license_status::text, '') <> 'licensed'
    from public.agents a
   where a.user_id = p_user and coalesce(a.account_mode, 'agent') = 'agent'
     and a.status::text = 'active' and not coalesce(a.is_deactivated, false)
     and not coalesce(a.is_inactive, false)
     and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
   order by a.created_at
   limit 1
$$;
revoke all on function galaxy_operations.checkin_agent(uuid) from public, anon, authenticated;

-- 4. Today's check-in state plus the Home "Today" card facts.
create or replace function public.galaxy_checkin_today()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  ag record;
  c record;
  today date := (now() at time zone 'America/Phoenix')::date;
  v_licensed boolean;
  v_hire date;
  v_days date[];
  v_streak int := 0;
  d date;
  v_prompt boolean;
  v_settings jsonb;
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then
    return jsonb_build_object('eligible', false);
  end if;
  select * into ag from galaxy_operations.checkin_agent(auth.uid());
  if ag.agent_id is null then return jsonb_build_object('eligible', false); end if;
  select * into c from public.galaxy_daily_checkins where user_id = auth.uid() and day = today;

  select coalesce(a.license_status::text, '') = 'licensed' into v_licensed
    from public.agents a where a.id = ag.agent_id;

  select max(h.hire_day) into v_hire
    from galaxy_operations.verified_agent_hire_dates h where h.agent_id = ag.agent_id;
  if v_hire is not null and (v_hire > today or v_hire < today - 13) then v_hire := null; end if;

  -- Streak: consecutive weekdays with a check-in, counted back from today (or yesterday while
  -- today's is still open). A weekend day with no check-in never breaks it.
  select array_agg(x.day) into v_days
    from public.galaxy_daily_checkins x where x.user_id = auth.uid() and x.day >= today - 60;
  d := case when c.user_id is not null then today else today - 1 end;
  while d >= today - 60 loop
    if d = any(coalesce(v_days, '{}'::date[])) then
      v_streak := v_streak + 1;
    elsif extract(isodow from d) < 6 then
      exit;
    end if;
    d := d - 1;
  end loop;

  select coalesce(p.morning_huddle, true) into v_prompt
    from public.notification_prefs p where p.user_id = auth.uid();

  select jsonb_object_agg(s.key, btrim(s.value)) into v_settings
    from public.system_settings s
   where s.key in ('team_huddle_url', 'slack_community_invite_url', 'weekend_session_title', 'weekend_session_url')
     and nullif(btrim(s.value), '') is not null;

  return jsonb_build_object('eligible', true, 'done', c.user_id is not null, 'day', today,
    'first_name', ag.first_name, 'needs_states', not ag.has_states,
    'licensed', coalesce(v_licensed, false),
    'streak', v_streak,
    'hire_day', v_hire,
    'prompt', coalesce(v_prompt, true),
    'huddle_url', v_settings ->> 'team_huddle_url',
    'slack_invite_url', v_settings ->> 'slack_community_invite_url',
    'weekend_title', v_settings ->> 'weekend_session_title',
    'weekend_url', v_settings ->> 'weekend_session_url');
end $$;
revoke all on function public.galaxy_checkin_today() from public, anon;
grant execute on function public.galaxy_checkin_today() to authenticated;

-- 3. Submit: same checks as before, plus study minutes for unlicensed agents.
drop function if exists public.galaxy_submit_checkin(integer, integer, integer, text[]);
create or replace function public.galaxy_submit_checkin(
  p_ap integer, p_referrals integer, p_hires integer, p_states text[] default null, p_study integer default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare ag record; today date := (now() at time zone 'America/Phoenix')::date; merged text[];
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then
    raise exception 'Access denied' using errcode = '42501';
  end if;
  select * into ag from galaxy_operations.checkin_agent(auth.uid());
  if ag.agent_id is null then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_ap is null or p_ap < 0 or p_ap > 1000000 or p_referrals is null or p_referrals < 0 or p_referrals > 1000
     or p_hires is null or p_hires < 0 or p_hires > 1000 or (p_study is not null and (p_study < 0 or p_study > 1440)) then
    raise exception 'Invalid goals' using errcode = '22023';
  end if;
  insert into public.galaxy_daily_checkins (user_id, agent_id, day, ap_goal, referral_goal, hire_goal, study_goal)
  values (auth.uid(), ag.agent_id, today, p_ap, p_referrals, p_hires, p_study)
  on conflict (user_id, day) do update
    set ap_goal = excluded.ap_goal, referral_goal = excluded.referral_goal,
        hire_goal = excluded.hire_goal, study_goal = excluded.study_goal, updated_at = now();
  if coalesce(array_length(p_states, 1), 0) > 0 then
    merged := galaxy_operations.apply_license_states(ag.agent_id, p_states, 'site',
      'checkin:' || auth.uid() || ':' || today, array_to_string(p_states, ','));
  end if;
  return jsonb_build_object('ok', true, 'states', merged);
end $$;
revoke all on function public.galaxy_submit_checkin(integer, integer, integer, text[], integer) from public, anon;
grant execute on function public.galaxy_submit_checkin(integer, integer, integer, text[], integer) to authenticated;

-- 5. Hype bar: live body (2026-12-19 pg_get_functiondef) with study minutes in 'mine'.
create or replace function public.galaxy_hype_bar()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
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
  select jsonb_build_object('ap', c.ap_goal, 'referrals', c.referral_goal, 'hires', c.hire_goal,
                            'study', c.study_goal) into mine
    from public.galaxy_daily_checkins c where c.user_id = auth.uid() and c.day = today;
  return jsonb_build_object(
    'progress', round(case when s.day = today then s.posted_ap else 0 end) + 10000,
    'goal', coalesce(goal, 40000),
    'deals', case when s.day = today then s.deals else 0 end,
    'events', case when s.day = today then s.events else '[]'::jsonb end,
    'mine', mine);
end $$;
revoke all on function public.galaxy_hype_bar() from public, anon;
grant execute on function public.galaxy_hype_bar() to authenticated;
