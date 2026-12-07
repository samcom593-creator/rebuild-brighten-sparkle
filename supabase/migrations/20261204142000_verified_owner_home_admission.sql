-- Only the canonical owner with an active session and workspace membership is exempt.
-- The original film positions, course outcomes and access rules for every other person are preserved.
create or replace function public.galaxy_orientation_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text := galaxy_operations.required_orientation_track(learner);
  next_film text;
  saved_position integer;
  orientation_done boolean;
  sales_count integer := 0;
  sales_done boolean;
  approved boolean := false;
begin
  if track is not null then
    select f.film,f.saved_seconds into next_film,saved_position
      from galaxy_operations.next_required_orientation(learner,track) f;
    sales_count := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
    approved := galaxy_operations.workspace_membership(learner) is not null;
  end if;
  sales_done := sales_count=6;
  orientation_done := track is not null and next_film is null;
  return jsonb_build_object('track',track,'film',next_film,'position',coalesce(saved_position,0),
    'orientation_complete',orientation_done,'sales_complete',sales_done,'sales_passed_count',sales_count,
    'workspace_eligible',approved,'admitted',case when public.is_sam() then public.galaxy_workspace_admitted() else approved and orientation_done and sales_done end);
end $$;

-- Existing realtime policies and reporting functions retain this function's OID.
-- Normal reads fail early for learners without the required sales receipts.
create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text;
begin
  if learner is null or galaxy_operations.workspace_membership(learner) is null then return false; end if;
  if public.is_sam() then
    return public.fn_user_login_blocked(learner) is false and public.fn_user_is_suspended(learner) is false;
  end if;
  if not coalesce(galaxy_operations.free_sales_course_completed(learner),false) then return false; end if;
  track := galaxy_operations.required_orientation_track(learner);
  return track is not null and not exists (
    select 1 from galaxy_operations.next_required_orientation(learner,track));
end $$;
