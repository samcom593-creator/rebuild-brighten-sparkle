begin;
set local lock_timeout = '2s';

-- The primary key on (user_id, film) bounds this read to two progress receipts.
-- Both the learner's status and the admission decision use the current track.
create or replace function galaxy_operations.next_required_orientation(p_user uuid,p_track text)
returns table(film text,saved_seconds integer) language sql stable set search_path='' as $$
  select f.film,coalesce(p.position,0)
  from galaxy_operations.orientation_films(p_track) f
  left join galaxy_operations.orientation_progress p on p.user_id=p_user and p.film=f.film
  where coalesce(p.position,0)<f.seconds
  order by f.sequence_number limit 1
$$;
revoke all on function galaxy_operations.next_required_orientation(uuid,text) from public,anon,authenticated;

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
    'workspace_eligible',approved,'admitted',approved and orientation_done and sales_done);
end $$;

-- Existing realtime policies and reporting functions retain this function's OID.
-- Normal reads fail early for learners without the required sales receipts.
create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text;
begin
  if learner is null or not coalesce(galaxy_operations.free_sales_course_completed(learner),false) then return false; end if;
  if galaxy_operations.workspace_membership(learner) is null then return false; end if;
  track := galaxy_operations.required_orientation_track(learner);
  return track is not null and not exists (
    select 1 from galaxy_operations.next_required_orientation(learner,track));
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
    raise insufficient_privilege using message='Complete your required courses and receive team access to open the workspace.';
  end if;
end $$;

-- Completion is written exclusively through the learner's security-definer
-- checkpoint and quiz RPCs. Keep the previous rollout's rows private.
alter table galaxy_operations.orientation_progress enable row level security;
revoke all on galaxy_operations.orientation_progress,galaxy_operations.orientation_existing_members from public,anon,authenticated;
revoke all on function public.galaxy_orientation_status(),public.galaxy_orientation_checkpoint(text,integer),
  public.galaxy_workspace_admitted() from public,anon;
grant execute on function public.galaxy_orientation_status(),public.galaxy_orientation_checkpoint(text,integer),
  public.galaxy_workspace_admitted() to authenticated;
notify pgrst,'reload schema';
commit;
