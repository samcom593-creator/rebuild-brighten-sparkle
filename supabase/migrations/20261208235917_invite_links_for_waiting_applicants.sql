-- A signed-in applicant who is still waiting on team access could not open an
-- invite link. The link page's first read was refused with "Your application is
-- awaiting team access", so the page told a new hire the link was broken while
-- the same link worked for anyone logged out (2026-12-08: one licensed hire
-- tried 19 times in 35 seconds).
--
-- Every RPC added below is already open to a logged-out visitor and none of them
-- reads the caller's identity, so a waiting applicant gets exactly what the
-- public gets. The two telemetry writes are insert-only; without them a waiting
-- applicant's page crashes were never recorded.
create or replace function public.galaxy_require_workspace()
returns void language plpgsql stable set search_path='' as $$
declare
  path text := current_setting('request.path',true);
  method text := current_setting('request.method',true);
  personal_leads boolean;
  lead_operations boolean;
begin
  if current_user<>'authenticated' or path in (
    '/rpc/galaxy_workspace_admitted','/rpc/galaxy_lead_access','/rpc/galaxy_leads_admitted',
    '/rpc/get_application_status','/rpc/has_licensing_proof','/rpc/my_workspace_application',
    '/rpc/galaxy_orientation_status','/rpc/galaxy_orientation_checkpoint',
    '/rpc/galaxy_free_sales_course','/rpc/galaxy_sales_lesson_checkpoint','/rpc/galaxy_submit_sales_quiz',
    -- Public invite, apply and licensing-checklist reads (anon may call each).
    '/rpc/get_invite_token_prefill','/rpc/invite_resume_login','/rpc/resolve_application_for_invitee',
    '/rpc/get_licensing_requirements_for_application','/rpc/landing_next_step_for',
    '/rpc/save_partial_application','/rpc/mark_partial_application_converted'
  ) or (method='POST' and path in ('/error_logs','/analytics_events')) then return; end if;
  if not public.galaxy_workspace_admitted() then
    raise insufficient_privilege using message='Your application is awaiting team access.';
  end if;
  personal_leads := path ~ '^/rpc/my_lead_';
  lead_operations := path ~ '^/rpc/(lead_bundle_|lead_item_|lead_pool_)'
    or path='/rpc/lead_call_evidence_audit'
    or path in ('/leads','/lead_bundles','/lead_bundle_grants','/lead_bundle_items',
      '/lead_bundle_events','/lead_item_recordings','/lead_phone_reveals','/lead_dial_taps');
  if (personal_leads or lead_operations) and not public.galaxy_leads_admitted()
    and not (not personal_leads and public.can_view_sold_calls()) then
    raise insufficient_privilege using message='Verify your insurance license and complete the required sales course to open Leads.';
  end if;
end $$;
