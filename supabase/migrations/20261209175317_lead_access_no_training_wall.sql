-- Sam, 2026-12-09: an agent "got locked out of leads when they were dialing. They said they had to update
-- their sales course… Make sure that's not the case… They can actually get up and start dialing."
--
-- What happened: the 200-lead rule took Samuel Nwankwo's leads back at 10:24 Phoenix while he was working
-- them. With the account empty, the lead gate fell back to its training checklist and told him to finish the
-- sales course (5 of 6 passed) and get his licence verified. Neither was the reason his leads were gone.
--
-- Third lockout from the same fallback in three days (12-07 licence, 12-08 unlicensed track, 12-09 course).
-- Since 12-07 anyone holding a lead opens My Leads whatever the checklist says, so the checklist only ever
-- met people whose account had just been emptied. It never decided who gets leads: Sam, Aisha and the
-- automatic packs decide that.
--
-- So the checklist no longer stands in front of My Leads. The page opens for anyone cleared onto the team
-- whose leads are not paused by the owner; an empty account shows the page's own "No leads assigned to you
-- yet". The sales course stays on Home as coaching, and the course and licence facts are still returned for
-- that card. license_required and course_required stay in the answer (always false) because the app that
-- is already open in agents' browsers refuses an answer without them.
create or replace function public.galaxy_lead_access()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  learner uuid := auth.uid();
  approved boolean := public.galaxy_workspace_admitted();
  owner_exempt boolean := approved and public.is_sam();
  track text;
  has_sale boolean := false;
  verified boolean := false;
  on_file boolean := false;
  assigned boolean := false;
  passed integer := 0;
  paused boolean := false;
begin
  if learner is not null then
    assigned := galaxy_operations.has_assigned_leads(learner);
    paused := not owner_exempt and galaxy_operations.lead_view_paused(learner);
    track := galaxy_operations.required_orientation_track(learner);
  end if;
  if track is not null then
    has_sale := galaxy_operations.orientation_has_recorded_sale(learner);
    verified := galaxy_operations.lead_license_verified(learner);
    on_file := has_sale and not verified and galaxy_operations.producer_license_on_file(learner);
    passed := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
  end if;
  return jsonb_build_object(
    'paused_by_owner',paused,
    -- Team clearance and the owner's pause are the only two things that close My Leads (Sam 2026-12-09).
    'allowed',approved and not paused,
    'workspace_eligible',approved,
    'assigned_leads',assigned,
    'license_verified',verified or on_file,
    'license_required',false,
    'license_on_file',on_file,
    'course_complete',passed=6,'course_required',false,
    'course_passed_count',passed,'has_recorded_sale',has_sale);
end $function$;

-- Every lead read and every lead-table policy asks this. It used to build the whole answer above, sale and
-- licence lookups included, on each request. It now asks only the two things that decide it, and must always
-- agree with galaxy_lead_access()->>'allowed' (pinned in scripts/test-lead-access-no-training-wall.mjs).
create or replace function public.galaxy_leads_admitted()
returns boolean
language sql
stable security definer
set search_path to ''
as $function$
  select coalesce(public.galaxy_workspace_admitted(), false)
     and (not galaxy_operations.lead_view_paused(auth.uid()) or coalesce(public.is_sam(), false));
$function$;

-- The refusal text on a direct lead request still named the licence and the course. After the change above
-- the only cleared person it can reach is one the owner paused. Patched in place so the rest of the request
-- gate (team access, sign-in code) stays exactly as production has it.
do $do$
declare
  d text;
  old_text constant text := 'Verify your insurance license and complete the required sales course to open Leads.';
  new_text constant text := 'Your leads are paused. Message Sam to get them resumed.';
begin
  if to_regprocedure('public.galaxy_require_workspace()') is null then return; end if;
  d := pg_get_functiondef('public.galaxy_require_workspace()'::regprocedure);
  if position(old_text in d) = 0 then return; end if;
  d := replace(d, old_text, new_text);
  execute d;
end $do$;

notify pgrst, 'reload schema';
