-- Sam directive 2026-12-07: if leads are granted into an agent's account, they can open and call them.
-- Applied live via MCP 2026-12-07 (47 assigned agents were locked out by the license/course gate).
create or replace function galaxy_operations.has_assigned_leads(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.lead_bundle_grants g
    join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
    where g.user_id=p_user and g.revoked_at is null
      and exists (select 1 from public.lead_bundle_items i where i.bundle_id=b.id and i.removed_at is null));
$$;
revoke all on function galaxy_operations.has_assigned_leads(uuid) from public, anon, authenticated;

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
  has_sale boolean := false;
  verified boolean := false;
  on_file boolean := false;
  assigned boolean := false;
  passed integer := 0;
  course_needed boolean := true;
begin
  if learner is not null then
    assigned := galaxy_operations.has_assigned_leads(learner);
  end if;
  if learner is not null and galaxy_operations.required_orientation_track(learner) is not null then
    has_sale := galaxy_operations.orientation_has_recorded_sale(learner);
    verified := galaxy_operations.lead_license_verified(learner);
    on_file := has_sale and not verified and galaxy_operations.producer_license_on_file(learner);
    passed := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
  end if;
  course_needed := not (owner_exempt or has_sale);
  return jsonb_build_object(
    -- Leads an owner/manager granted into the account always open (Sam 2026-12-07).
    'allowed',approved and (owner_exempt or assigned or ((verified or on_file) and (not course_needed or passed=6))),
    'workspace_eligible',approved,
    'assigned_leads',assigned,
    'license_verified',verified or on_file,'license_required',not (owner_exempt or assigned),
    'license_on_file',on_file,
    'course_complete',passed=6,'course_required',course_needed and not assigned,
    'course_passed_count',passed,'has_recorded_sale',has_sale);
end $function$;
