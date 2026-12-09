-- Sam, 2026-12-09, about the team total on his own Home: "only mine. true".
-- His own Home shows the real posted team total. Everyone else, the leaderboard, the live board and the
-- hype bar keep the +$10,000 set in 20261208024000_team_production_plus_10k.sql.
--
-- Only the p_true path changes. That path was already limited to the owner with a live session
-- (public.is_sam()), so no other caller can receive the real figure. The app asks for p_true only on the
-- owner's Home and never while he is presenting. galaxy_hype_bar() is not touched.

create or replace function public.galaxy_recognition_total(p_start date, p_end date, p_true boolean DEFAULT false)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path TO ''
as $function$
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
  return jsonb_build_object(
    'amount',case when p_true then totals.posted_ap else totals.posted_ap+10000 end,
    'deals',totals.team_deals);
end $function$;
