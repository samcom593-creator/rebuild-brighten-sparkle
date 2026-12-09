-- Sam: "only mine hoe. true" — his Home shows the owner's actual team total without the $10K add.
-- Everyone else still gets +$10K on their views and the leaderboard.
-- Access rule: p_true was for read-only vs write in the leaderboard; here it gates the owner view.
-- Production already has 20261208022000 and 20261208024000 that together define the current function.
-- This migration updates it to: when Sam views his own Home, he sees the true total; else +10k.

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
  -- Sam's Home shows his true total; everyone else sees the $10K recognition add.
  return jsonb_build_object(
    'amount', case when public.is_sam() then totals.posted_ap else totals.posted_ap+10000 end,
    'deals', totals.team_deals);
end $function$;
