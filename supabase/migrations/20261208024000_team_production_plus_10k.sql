-- Sam 2026-12-07 night: always add $10,000 to team production numbers (card + hype bar). Goal stays $30,000.
CREATE OR REPLACE FUNCTION public.galaxy_recognition_total(p_start date, p_end date, p_true boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare totals record;
begin
  if auth.uid() is null or (case when p_true then public.is_sam() is not true
    else (public.leaderboard_viewer_is_teammate() or public.is_sam()) is not true end) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>3660 then
    raise exception 'Invalid reporting window' using errcode='22023';
  end if;
  select * into totals from galaxy_operations.team_policy_totals(p_start,p_end);
  return jsonb_build_object('amount',totals.posted_ap+10000,'deals',totals.team_deals);
end $function$;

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
    'progress', round(case when s.day = today then s.posted_ap else 0 end) + 10000,
    'goal', coalesce(goal, 40000),
    'deals', case when s.day = today then s.deals else 0 end,
    'events', case when s.day = today then s.events else '[]'::jsonb end,
    'mine', mine);
end $function$;
