-- builders-4 (2026-12-19): one definition of "downline".
--
-- Measured live: get_downline_agent_ids walked invited_by_manager_id only, while the roster
-- (fn_team_agent_ids), the call sheet and apex_can_read_agent walk manager_id. 331 agents carry
-- manager_id, 241 invited_by_manager_id, 90 have manager_id only and 16 disagree; for 6 of the 17
-- active leaders the two walks return different teams today. So the manager home, team targets
-- (get_daily_production_targets via my_downline_agent_ids) and the leader digest counted a
-- different team than My Team listed.
--
-- The walk now follows the roster's edge, coalesce(manager_id, invited_by_manager_id), so one
-- person belongs to one leader and is never counted twice across two leaders. Same signature,
-- same root-plus-downline result shape, same is_deactivated filter; UNION still ends any cycle.
--
-- Measured against fn_team_agent_ids per active leader (14): old walk matched 8, this walk
-- matches 11; the other 3 differ only by canonical-alias rows, never by the edge. Of the 16
-- rows whose two columns disagree, 13 were invited by an admin (no access change) and 2 active
-- agents move from their inviter to the leader My Team already lists them under.
-- Idempotent; sends nothing; writes no rows.

CREATE OR REPLACE FUNCTION public.get_downline_agent_ids(p_root_agent_id uuid)
 RETURNS TABLE(agent_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH RECURSIVE downline AS (
    SELECT id FROM public.agents WHERE id = p_root_agent_id
    UNION
    SELECT a.id FROM public.agents a
    INNER JOIN downline d ON coalesce(a.manager_id, a.invited_by_manager_id) = d.id
    WHERE a.is_deactivated = false
  )
  SELECT id FROM downline;
$function$;
