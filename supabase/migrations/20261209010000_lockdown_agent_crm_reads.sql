-- Lockdown 1 of 3 (Sam 2026-12-08): "agents should not be able to just log in and look around our CRMs".
-- Audit (rolled-back impersonation of a regular agent, ~/business-ops/audits/2026-12-08-lockdown):
--   sellable_leads_match('{}')      -> 189,879 client leads (name, phone, email) to ANY signed-in agent
--   crm_agents_export()             -> 292 agents (email, phone, NPN): crm_can_read_roster() admits every active agent
--   7 definer views                 -> call recordings + lead names, every agent's email, roster internals
--   application_contact_log         -> USING (true): every recruit's contact notes
--   manager_alerts                  -> USING (true): every recruiting alert payload
--   sam_daily_tasks                 -> any signed-in user could read AND edit Sam's task list
--   system_settings                 -> Discord webhook URLs (private channel included) readable by agents
-- Nothing in src/ reads the revoked views or functions; service_role and definer RPCs keep working.

-- 1. The sellable lead book is an owner tool (Lead Manager / bots), never an agent read.
revoke execute on function public.sellable_leads_match(jsonb) from public, anon, authenticated;
grant execute on function public.sellable_leads_match(jsonb) to service_role;
do $patch$
declare def text := pg_get_functiondef('public.sellable_leads_match(jsonb)'::regprocedure);
begin
  if def not like '%lockdown_owner_only%' then
    def := replace(def,
      'where s.phone10 ~ ''^[0-9]{10}$''',
      'where (auth.uid() is null or public.can_view_sold_calls()) /* lockdown_owner_only */ and s.phone10 ~ ''^[0-9]{10}$''');
    if def not like '%lockdown_owner_only%' then raise exception 'sellable_leads_match body changed; patch by hand'; end if;
    execute def;
  end if;
end $patch$;

-- 2. Full roster export (email/phone/NPN for every agent): owner and admins only.
do $patch$
declare def text := pg_get_functiondef('public.crm_agents_export()'::regprocedure);
begin
  if def not like '%lockdown_admin_export%' then
    def := replace(def, 'where public.crm_can_read_roster()',
      'where (public.apex_is_admin() or public.can_view_sold_calls()) /* lockdown_admin_export */');
    if def not like '%lockdown_admin_export%' then raise exception 'crm_agents_export body changed; patch by hand'; end if;
    execute def;
  end if;
end $patch$;

-- 3. Any agent's contract level: not an agent read (definer callers keep it).
revoke execute on function public.fn_agent_contract_pct_live(uuid) from public, anon, authenticated;

-- 4. Views with contact data, call recordings or roster internals and no reader in the app.
do $views$
declare v text;
begin
  foreach v in array array['v_readymode_coaching_queue','v_readymode_off_script','v_agent_with_downline_production',
    'v_unsendable_contacts','v_onboarding_integrity','v_agent_owner_truth','v_recruiter_bounty_candidates'] loop
    if to_regclass('public.'||v) is not null then
      execute format('revoke all on public.%I from anon, authenticated', v);
      execute format('grant select on public.%I to service_role', v);
    end if;
  end loop;
end $views$;

-- 5. Recruit contact notes: only rows whose application the caller can already see (applications RLS applies).
drop policy if exists acl_authed_read on public.application_contact_log;
create policy acl_visible_application_read on public.application_contact_log
  for select to authenticated
  using (exists (select 1 from public.applications a where a.id = application_contact_log.application_id));

-- 6. Recruiting alerts: admins, or the alert's application is visible to the caller.
drop policy if exists manager_alerts_authenticated_read on public.manager_alerts;
create policy manager_alerts_visible_read on public.manager_alerts
  for select to authenticated
  using ((select public.apex_is_admin())
    or exists (select 1 from public.applications a where a.id = manager_alerts.application_id));

-- 7. Sam's own task list.
drop policy if exists sam_daily_tasks_admin_all on public.sam_daily_tasks;
create policy sam_daily_tasks_owner_all on public.sam_daily_tasks
  for all to authenticated
  using ((select public.is_sam()) or (select public.apex_is_admin()))
  with check ((select public.is_sam()) or (select public.apex_is_admin()));

-- 8. Settings: webhook URLs and bot endpoints are credentials too.
drop policy if exists "read non-secret system settings" on public.system_settings;
create policy "read non-secret system settings" on public.system_settings
  for select to authenticated
  using (public.apex_is_admin() or not (
    lower(key) ~ '(secret|token|cookie|password|_key|webhook|bot_url|drain)'
    or key = any (array['stripe_webhook_apex','service_role_key'])));
