-- builders-3 (2026-12-19): agents UPDATE scope + pay/carrier-token column guard.
--
-- Measured on the live catalog before writing this:
--   * agents_update_scoped is RESTRICTIVE: USING (admin OR manager OR own row), WITH CHECK null.
--     Its manager branch carries no team scope, so the only thing keeping a role holder on
--     their own team is the permissive "Managers can update team agent onboarding stage",
--     which scopes by invited_by_manager_id only (90 downline rows are linked by manager_id
--     alone, so they fall outside it).
--   * authenticated holds table-level UPDATE on public.agents, which covers comp_percentage,
--     contract_percentage, override_rate, insuracloud_api_token, comp_approval_status,
--     leader_notes, is_manager and account_mode. Combined with "Agents can update own record",
--     any signed-in agent can rewrite their OWN comp % or manager flag straight from the
--     browser. Every legitimate writer of those columns is a SECURITY DEFINER function
--     (rp_update_agent_comp, set_my_insuracloud_token, invitation_apply_terms,
--     set_account_mode) or an admin screen, so a direct non-admin write has no honest use.
--
-- This migration:
--   1. scopes the restrictive UPDATE policy: admin, own row, or a manager on a row inside
--      their own downline (apex_can_read_agent walks manager_id AND invited_by_manager_id),
--      with the same WITH CHECK;
--   2. widens the onboarding-stage policy to the same downline walk;
--   3. adds a BEFORE UPDATE guard that refuses a direct (role = authenticated), non-admin
--      change to pay, carrier-token and leader-flag columns. Definer RPCs run as the function
--      owner, so they are unaffected; admins are unaffected.
-- Idempotent. Sends nothing, deletes nothing, rewrites no rows.

alter policy agents_update_scoped on public.agents
  using (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    or user_id = (select auth.uid())
    or (public.has_role((select auth.uid()), 'manager'::public.app_role) and public.apex_can_read_agent(id))
  )
  with check (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    or user_id = (select auth.uid())
    or (public.has_role((select auth.uid()), 'manager'::public.app_role) and public.apex_can_read_agent(id))
  );

alter policy "Managers can update team agent onboarding stage" on public.agents
  using (
    public.has_role((select auth.uid()), 'manager'::public.app_role) and public.apex_can_read_agent(id)
  )
  with check (
    public.has_role((select auth.uid()), 'manager'::public.app_role) and public.apex_can_read_agent(id)
  );

create or replace function public.fn_guard_agent_pay_columns()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  -- Only direct client writes are judged. SECURITY DEFINER RPCs, service role, cron and
  -- migrations run as another role and pass through untouched.
  if current_user <> 'authenticated' then
    return new;
  end if;
  if coalesce(public.apex_is_admin(), false) then
    return new;
  end if;
  if new.comp_percentage is distinct from old.comp_percentage
     or new.contract_percentage is distinct from old.contract_percentage
     or new.override_rate is distinct from old.override_rate
     or new.comp_approval_status is distinct from old.comp_approval_status
     or new.comp_approved_at is distinct from old.comp_approved_at
     or new.comp_approved_by is distinct from old.comp_approved_by
     or new.insuracloud_api_token is distinct from old.insuracloud_api_token
     or new.leader_notes is distinct from old.leader_notes
     or new.is_manager is distinct from old.is_manager
     or new.account_mode is distinct from old.account_mode
  then
    raise exception 'Pay, carrier login and leader settings are changed by the owner only'
      using errcode = '42501';
  end if;
  return new;
end
$function$;

revoke all on function public.fn_guard_agent_pay_columns() from public, anon, authenticated;

drop trigger if exists trg_guard_agent_pay_columns on public.agents;
create trigger trg_guard_agent_pay_columns
  before update of comp_percentage, contract_percentage, override_rate, comp_approval_status,
                   comp_approved_at, comp_approved_by, insuracloud_api_token, leader_notes,
                   is_manager, account_mode
  on public.agents
  for each row execute function public.fn_guard_agent_pay_columns();
