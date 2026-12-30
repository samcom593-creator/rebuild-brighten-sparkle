-- Sam 2026-12-04: the orientation films and six sales lessons are offered, never
-- required to sign in or post a deal. 20261204015000 and 20261204040500 made
-- them a condition of galaxy_workspace_admitted(), which also feeds the
-- PostgREST pre-request hook and every edge function's workspace check, so
-- every closer but the owner was locked out of the workspace and post-deal.
--
-- Admission returns to the 2026-12-03 team-membership rule
-- (galaxy_operations.workspace_membership), and a blocked or suspended login
-- stays closed. Film and lesson progress is still saved and reported so
-- anyone can resume the training. Applied live 2026-12-04 before this file
-- merged; every statement is create-or-replace, so the deploy re-run is a no-op.

create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare learner uuid := auth.uid();
begin
  -- Sam 2026-12-04: training is offered, never required to log in or post a deal.
  -- Team membership (the 2026-12-03 rule) opens the workspace; a blocked or
  -- suspended login stays closed.
  return learner is not null
    and galaxy_operations.workspace_membership(learner) is not null
    and public.fn_user_login_blocked(learner) is not true
    and public.fn_user_is_suspended(learner) is not true;
end $$;

create or replace function public.galaxy_orientation_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text := galaxy_operations.required_orientation_track(learner);
  next_film text;
  saved_position integer;
  sales_count integer := 0;
  approved boolean := false;
begin
  if track is not null then
    select f.film,f.saved_seconds into next_film,saved_position
      from galaxy_operations.next_required_orientation(learner,track) f;
    sales_count := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
    approved := galaxy_operations.workspace_membership(learner) is not null;
  end if;
  -- Progress is still reported so the films and lessons can be resumed, but
  -- admission no longer depends on them.
  return jsonb_build_object('track',track,'film',next_film,'position',coalesce(saved_position,0),
    'orientation_complete',track is not null and next_film is null,'sales_complete',sales_count=6,
    'sales_passed_count',sales_count,'workspace_eligible',approved,'admitted',public.galaxy_workspace_admitted());
end $$;

create or replace function public.galaxy_require_workspace()
returns void language plpgsql stable set search_path='' as $$
declare path text := current_setting('request.path',true);
begin
  if current_user <> 'authenticated' or path in (
    '/rpc/galaxy_workspace_admitted','/rpc/get_application_status','/rpc/has_licensing_proof',
    '/rpc/my_workspace_application','/rpc/galaxy_orientation_status','/rpc/galaxy_orientation_checkpoint',
    '/rpc/galaxy_free_sales_course','/rpc/galaxy_sales_lesson_checkpoint','/rpc/galaxy_submit_sales_quiz'
  ) then return; end if;
  if not public.galaxy_workspace_admitted() then
    raise insufficient_privilege using message='Your account is awaiting team access.';
  end if;
end $$;

notify pgrst,'reload schema';
