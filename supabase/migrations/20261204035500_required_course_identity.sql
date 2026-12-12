begin;
set local lock_timeout = '2s';

-- The established identity and suspension resolvers use this family key. All
-- lookups on the authenticated request path must be bounded by one login/family.
create index if not exists agents_training_family_key
  on public.agents ((coalesce(nullif(canonical_agent_id,id),id)));
create index if not exists applications_training_login_email
  on public.applications (lower(email),created_at desc,id);

create or replace function galaxy_operations.required_orientation_track(p_user uuid)
returns text language plpgsql stable set search_path='' as $$
declare
  track text;
begin
  if p_user is null or p_user is distinct from auth.uid() then return null; end if;

  if exists(select 1 from public.agents a where a.user_id=p_user) then
    -- The existing resolver rejects banned/suspended logins, ambiguous families
    -- and inactive or terminated canonical agents. Never fall back around it.
    select case when a.license_status::text='licensed' then 'licensed' else 'unlicensed' end
      into track from public.agents a where a.id=public.training_canonical_self_id();
    return track;
  end if;

  -- Staff can have a login without an agent row. New applicants can begin
  -- training on the same identity before staffing approves workspace access.
  if not exists(select 1 from auth.users u where u.id=p_user)
     or public.fn_user_login_blocked(p_user) or public.fn_user_is_suspended(p_user) then
    return null;
  end if;
  select case when a.license_status='licensed' or a.license_progress='licensed'
              then 'licensed' else 'unlicensed' end into track
    from public.my_workspace_application() a;
  return coalesce(track,'unlicensed');
end $$;

revoke all on function galaxy_operations.required_orientation_track(uuid) from public,anon,authenticated;
commit;
