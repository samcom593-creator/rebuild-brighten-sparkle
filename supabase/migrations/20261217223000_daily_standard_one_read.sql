-- The agent dashboard's momentum card waited about 1.4s (137 calls). fn_my_daily_standard read
-- v_production_canonical once for the week and then once more for every day of the agent's streak.
-- Each read of that view costs about 130ms, so agents on a streak waited longest, and a streak near
-- 60 days would run past get_my_agent_momentum's 8s limit. Read the view once (today back 90 days,
-- the furthest the streak can look) and count the streak from those rows. Same answers as before.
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
  v_days date[];
begin
  select a.id into v_agent from agents a where a.user_id = auth.uid() limit 1;
  if v_agent is null then
    select a.id into v_agent from agents a join profiles p on p.id = a.profile_id where p.user_id = auth.uid() limit 1;
  end if;
  if v_agent is null then return jsonb_build_object('has_agent', false); end if;
  select coalesce(m.canonical_agent_id, v_agent) into v_canon from v_agent_canonical_map m where m.agent_id = v_agent;
  v_canon := coalesce(v_canon, v_agent);

  -- One read covers today, the 7-day count (which, as before, has no upper date bound) and every day
  -- the streak can reach: it starts today or yesterday and looks back at most 90 days.
  select count(*) filter (where posted_date = v_today),
         count(*) filter (where posted_date > v_today - 7),
         coalesce(sum(annual_premium) filter (where posted_date = v_today), 0),
         array_agg(posted_date) filter (where posted_date <= v_today)
    into v_deals_today, v_deals_7d, v_ap_today, v_days
  from v_production_canonical where agent_id in (v_agent, v_canon) and posted_date > v_today - 91;

  -- Streak: consecutive calendar days with >= goal deals, ending today (or yesterday while today is
  -- still open). Agents sell on weekends, so weekends count.
  v_d := v_today;
  if v_deals_today < v_goal then v_d := v_today - 1; end if;
  while v_streak < 90 and (select count(*) from unnest(v_days) as d(day) where d.day = v_d) >= v_goal loop
    v_streak := v_streak + 1;
    v_d := v_d - 1;
  end loop;

  return jsonb_build_object('has_agent', true, 'today', v_today, 'goal', v_goal,
    'deals_today', v_deals_today, 'ap_today', v_ap_today, 'deals_7d', v_deals_7d,
    'hit', v_deals_today >= v_goal, 'streak', v_streak);
end;
$$;

revoke all on function public.fn_my_daily_standard() from public, anon;
grant execute on function public.fn_my_daily_standard() to authenticated;
