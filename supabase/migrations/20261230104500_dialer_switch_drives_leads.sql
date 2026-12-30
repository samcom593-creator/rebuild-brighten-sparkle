-- One switch (Sam 2026-12-28): "if I turn their leads on to Galaxy Dialer, I don't have to go back to lead manager.
-- If I turn their leads off from Galaxy Dialer, I want their shit off."
-- The seat switch on the dialer page (and the Dialer switch in Lead Manager, which calls the same function) now also
-- hides or brings back that person's leads, through lead_view_pause_set, the function behind Lead Manager's Leads switch,
-- so the pause row, the hold and who pressed it are recorded exactly as if that switch had been used.
-- Only the owner's press does this. Seats the rules close (unpaid, no sale) leave leads alone, as before.
-- Every earlier line of the function is unchanged. Applying this changes nobody's seat or leads.

CREATE OR REPLACE FUNCTION public.galaxy_owner_dialer_seat(p_user_id uuid, p_on boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_wk date := date_trunc('week', (now() at time zone 'America/Phoenix'))::date;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  if coalesce(p_on, false) then
    update public.dialer_agent_logins l
       set active = true, off_reason = null, rules_reset_at = now(), updated_at = now()
     where l.user_id = p_user_id and l.owner_switch and not l.active;
    update public.dialer_agent_logins l set waived_week = v_wk
     where l.user_id = p_user_id and l.owner_switch
       and exists (select 1 from galaxy_operations.dialer_seat_eval() e where e.user_id = p_user_id and e.block = 'unpaid');
    insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'on', 'owner');
    -- Sam 2026-12-28: one switch. Their leads come back with the seat. A seat that a lead review keeps shut stays shut, and so do the leads.
    if galaxy_operations.lead_view_paused(p_user_id)
       and exists (select 1 from public.dialer_agent_logins l where l.user_id = p_user_id and l.owner_switch and l.active) then
      perform public.lead_view_pause_set(p_user_id, false);
    end if;
  else
    update public.dialer_agent_logins l set active = false, off_reason = null, updated_at = now()
     where l.user_id = p_user_id and l.owner_switch and l.active;
    insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'off', 'owner');
    -- Off hides their leads too. Nothing is taken back. Never the owner's own leads.
    if p_user_id is distinct from auth.uid() and not galaxy_operations.lead_view_paused(p_user_id)
       and exists (select 1 from public.dialer_agent_logins l where l.user_id = p_user_id and l.owner_switch) then
      perform public.lead_view_pause_set(p_user_id, true);
    end if;
  end if;
  return public.galaxy_owner_dialer_floor();
end $function$;

revoke all on function public.galaxy_owner_dialer_seat(uuid, boolean) from public, anon;
grant execute on function public.galaxy_owner_dialer_seat(uuid, boolean) to authenticated;
