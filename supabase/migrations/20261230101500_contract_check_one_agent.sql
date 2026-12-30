begin;
-- One agent's contract check built the contracting status of every active agent (about 170) and kept one row, because
-- the lookup compared v.agent_id with a.id, which let the planner hash the whole view. p_agent is the same value
-- (a.id=p_agent above) and pins the view to that agent. Measured 2026-12-29: about 170 ms to 21 ms per check, same answer for
-- 219 agents x 4 carrier choices. Used by the dialer session, Post a Deal, the money board and the seat sync.
CREATE OR REPLACE FUNCTION galaxy_operations.verified_carrier_contract(p_agent uuid, p_carrier uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select from public.agents a
    where a.id=p_agent and a.user_id is not null and a.status::text='active'
      and not coalesce(a.is_inactive,false) and not coalesce(a.is_deactivated,false)
      and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
      and exists (
        select from public.carriers c
        where (p_carrier is null or c.id=p_carrier or c.id=(
                 select e.id from public.carriers t join public.carriers e on lower(e.name)='ethos'
                 where t.id=p_carrier and lower(t.name)='trustage' limit 1)) and (
          exists (select from public.v_contracting_carrier_cases v
            where v.agent_id=p_agent and v.match_basis in ('agentlink_id','email')
              and public.repost_carrier_key(v.carrier_name)=public.repost_carrier_key(c.name)
              and v.lifecycle='verified_ready_to_write')
          or exists (select from public.agentlink_contracts ac
            where ac.agent_id=p_agent and ac.carrier_id=c.id and lower(ac.status)='active')
          or exists (select from public.contract_review_marks m
            join public.contract_review_config cfg on cfg.singleton and cfg.version=m.version
            join public.contract_review_carriers k on k.carrier_key=m.carrier_key
            where m.agent_id=p_agent and k.carrier_id=c.id)
          or (lower(c.name)='ethos' and exists (
            select from public.ethos_sheet_person_state s
            where s.in_hierarchy
              and nullif(regexp_replace(a.nipr_number,'[^0-9]','','g'),'') in (s.npn, s.upline_npn)
          ))
        )
      )
  )
$function$

;
revoke all on function galaxy_operations.verified_carrier_contract(uuid,uuid) from public, anon, authenticated;
commit;
