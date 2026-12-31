-- Any agent login could read Sam's Discord webhook links (private channel included), every manager alert
-- and every recruit contact note, and could edit Sam's own task list. Probe of a regular agent, 2026-12-30:
-- 4 tables open. This is the still-missing part of PR #287; its other reads are already closed on main.
-- Definer functions, crons and service_role are not affected by these rules.

-- Recruit contact notes: only for an application the caller can already see (applications rules apply).
drop policy if exists acl_authed_read on public.application_contact_log;
drop policy if exists contact_log_read_with_application on public.application_contact_log;
create policy contact_log_read_with_application on public.application_contact_log
  for select to authenticated
  using ((select public.apex_is_admin())
    or exists (select 1 from public.applications a where a.id = application_contact_log.application_id));

-- Recruiting alerts: the same rule.
drop policy if exists manager_alerts_authenticated_read on public.manager_alerts;
drop policy if exists manager_alerts_read_with_application on public.manager_alerts;
create policy manager_alerts_read_with_application on public.manager_alerts
  for select to authenticated
  using ((select public.apex_is_admin())
    or exists (select 1 from public.applications a where a.id = manager_alerts.application_id));

-- Sam's own task list, and the two views over it.
drop policy if exists sam_daily_tasks_admin_all on public.sam_daily_tasks;
create policy sam_daily_tasks_admin_all on public.sam_daily_tasks
  for all to authenticated
  using ((select public.apex_is_admin()))
  with check ((select public.apex_is_admin()));
alter view public.v_sam_today_tasks set (security_invoker = true);
alter view public.v_sam_week_tasks set (security_invoker = true);

-- Settings: a webhook link lets anyone post as the bot, so it is a credential.
drop policy if exists "read non-secret system settings" on public.system_settings;
create policy "read non-secret system settings" on public.system_settings
  for select to authenticated
  using ((select public.apex_is_admin())
    or lower(key) !~ '(secret|token|cookie|password|_key|webhook|bot_url|drain|master_invite|_backup)');
