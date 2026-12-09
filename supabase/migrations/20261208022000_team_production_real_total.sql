-- Sam 2026-12-07: the signed-in leaderboard card says "Team production" and shows real
-- posted AP, matching the ranked rows. No $10K recognition add-on, no deal counter.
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
  return jsonb_build_object('amount',totals.posted_ap,'deals',totals.team_deals);
end $function$;
