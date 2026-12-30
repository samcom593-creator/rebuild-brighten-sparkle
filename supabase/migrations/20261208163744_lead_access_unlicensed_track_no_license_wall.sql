-- Mirrored from production schema_migrations (applied directly on 20261208, version 20261208163744).
-- Sam directive 2026-12-08: no licence is needed to start. A team member on the
-- unlicensed track is never asked for a licence before opening My Leads.
-- Before this, an unlicensed member only got in while at least one lead sat in
-- the account, so any take-back or the 48-hour reclaim put them back behind a
-- licence check they cannot pass. Licensed-track rules are unchanged.
CREATE OR REPLACE FUNCTION public.galaxy_lead_access()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  learner uuid := auth.uid();
  approved boolean := public.galaxy_workspace_admitted();
  owner_exempt boolean := approved and public.is_sam();
  track text;
  no_license_track boolean := false;
  has_sale boolean := false;
  verified boolean := false;
  on_file boolean := false;
  assigned boolean := false;
  passed integer := 0;
  course_needed boolean := true;
begin
  if learner is not null then
    assigned := galaxy_operations.has_assigned_leads(learner);
    track := galaxy_operations.required_orientation_track(learner);
  end if;
  if track is not null then
    has_sale := galaxy_operations.orientation_has_recorded_sale(learner);
    verified := galaxy_operations.lead_license_verified(learner);
    on_file := has_sale and not verified and galaxy_operations.producer_license_on_file(learner);
    passed := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
    no_license_track := track = 'unlicensed';
  end if;
  course_needed := not (owner_exempt or has_sale);
  return jsonb_build_object(
    -- Leads an owner/manager granted into the account always open (Sam 2026-12-07).
    -- The unlicensed track is never held on a licence (Sam 2026-12-08).
    'allowed',approved and (owner_exempt or assigned
      or ((verified or on_file or no_license_track) and (not course_needed or passed=6))),
    'workspace_eligible',approved,
    'assigned_leads',assigned,
    'license_verified',verified or on_file,
    'license_required',not (owner_exempt or assigned or no_license_track),
    'license_on_file',on_file,
    'course_complete',passed=6,'course_required',course_needed and not assigned,
    'course_passed_count',passed,'has_recorded_sale',has_sale);
end $function$;
