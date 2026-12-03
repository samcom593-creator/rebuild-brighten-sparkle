begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- The staffing requirement remains independent of video completion.
create or replace function galaxy_operations.workspace_membership(p_user uuid)
returns text language sql stable set search_path = '' as $$
  select case
    when exists (
      select 1 from public.user_roles r where r.user_id = p_user
      and r.role::text in ('admin','manager','va_manager','va','recruiter')
      and not exists (select 1 from public.agents a where a.user_id = r.user_id
        and (a.is_deactivated or a.status::text = 'terminated'))
    ) then 'staff'
    when exists (
      select 1 from public.agents a where a.user_id = p_user and a.status::text = 'active'
      and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and (a.contracted_at is not null or a.onboarding_completed_at is not null
        or a.production_unlocked_at is not null or a.first_deal_at is not null or a.has_production_access)
    ) then 'member'
  end
$$;
revoke all on function galaxy_operations.workspace_membership(uuid) from public, anon, authenticated;

-- Take the rollout snapshot once. Replaying the migration must not exempt later hires.
do $snapshot$
begin
  if to_regclass('galaxy_operations.orientation_existing_members') is null then
    create table galaxy_operations.orientation_existing_members (
      user_id uuid primary key references auth.users(id) on delete cascade
    );
    insert into galaxy_operations.orientation_existing_members (user_id)
      select u.id from auth.users u where galaxy_operations.workspace_membership(u.id) is not null;
  end if;
end;
$snapshot$;
alter table galaxy_operations.orientation_existing_members enable row level security;
revoke all on galaxy_operations.orientation_existing_members from public, anon, authenticated;

create table if not exists galaxy_operations.orientation_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  film text not null check (film in ('licensed-handoff','field-guide','licensing-roadmap','new-agent-welcome')),
  position integer not null default 0 check (position >= 0),
  last_seen_at timestamptz not null,
  pace_at timestamptz not null,
  primary key (user_id, film)
);
alter table galaxy_operations.orientation_progress enable row level security;
revoke all on galaxy_operations.orientation_progress from public, anon, authenticated;

-- Native playback reports fractions of seconds. The end event sends ceil(duration).
create or replace function galaxy_operations.orientation_films(p_track text)
returns table (sequence_number integer, film text, seconds integer)
language sql immutable set search_path = '' as $$
  select v.n, v.film, v.seconds from (values
    ('licensed',1,'licensed-handoff',56), ('licensed',2,'field-guide',139),
    ('unlicensed',1,'licensing-roadmap',115), ('unlicensed',2,'new-agent-welcome',29)
  ) as v(track,n,film,seconds) where v.track = p_track
$$;
revoke all on function galaxy_operations.orientation_films(text) from public, anon, authenticated;

create or replace function public.galaxy_orientation_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_track text;
  v_film text;
  v_position integer;
begin
  if v_user is not null and not exists (
    select 1 from galaxy_operations.orientation_existing_members where user_id = v_user
  ) and galaxy_operations.workspace_membership(v_user) is distinct from 'staff' then
    -- Reuse the training identity resolver. A blocked login, inactive agent or
    -- colliding canonical identity does not receive a training track.
    select case when a.license_status::text = 'licensed' then 'licensed' else 'unlicensed' end
      into v_track from public.agents a where a.id = public.training_canonical_self_id();
  end if;

  select f.film, coalesce(p.position,0) into v_film, v_position
    from galaxy_operations.orientation_films(v_track) f
    left join galaxy_operations.orientation_progress p on p.user_id = v_user and p.film = f.film
    where coalesce(p.position,0) < f.seconds
    order by f.sequence_number limit 1;
  return jsonb_build_object('track',v_track,'film',v_film,'position',coalesce(v_position,0));
end;
$$;
revoke all on function public.galaxy_orientation_status() from public, anon;
grant execute on function public.galaxy_orientation_status() to authenticated;

create or replace function public.galaxy_orientation_checkpoint(p_film text, p_position integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_status jsonb;
  v_seconds integer;
  v_now timestamptz;
  v_progress galaxy_operations.orientation_progress%rowtype;
  v_delta integer;
begin
  if v_user is null then raise insufficient_privilege using message = 'Sign in to save video progress.'; end if;
  -- Serializes the transition between films as well as concurrent tabs on the same film.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 96153));
  v_status := public.galaxy_orientation_status();
  if v_status->>'film' is null or p_film is distinct from (v_status->>'film') then return v_status; end if;
  select f.seconds into strict v_seconds from galaxy_operations.orientation_films(v_status->>'track') f
    where f.film = p_film;
  if p_position is null or p_position not between 0 and v_seconds then return v_status; end if;
  v_now := clock_timestamp();

  insert into galaxy_operations.orientation_progress (user_id, film, last_seen_at, pace_at)
    values (v_user, p_film, v_now, v_now - interval '1 second') on conflict do nothing;
  select * into strict v_progress from galaxy_operations.orientation_progress
    where user_id = v_user and film = p_film;
  v_delta := p_position - v_progress.position;
  if v_delta < 0 then return v_status; end if;

  if v_delta = 0 or v_now - v_progress.last_seen_at > interval '20 seconds' then
    -- A pause/reconnect starts at the last acknowledged second. Idle time cannot
    -- be banked. Keep at most one second of timing jitter and never move the clock back.
    update galaxy_operations.orientation_progress
      set last_seen_at = v_now, pace_at = greatest(pace_at, v_now - interval '1 second')
      where user_id = v_user and film = p_film;
    return v_status;
  end if;

  -- The virtual clock spends one real second per two video seconds. Keeping it
  -- across checkpoints prevents small rounding allowances from adding up on retries.
  if v_delta > extract(epoch from v_now - v_progress.pace_at) * 2 then return v_status; end if;
  update galaxy_operations.orientation_progress
    set position = p_position, last_seen_at = v_now,
        pace_at = greatest(v_now - interval '1 second', pace_at + v_delta * interval '0.5 second')
    where user_id = v_user and film = p_film;
  return public.galaxy_orientation_status();
end;
$$;
revoke all on function public.galaxy_orientation_checkpoint(text, integer) from public, anon;
grant execute on function public.galaxy_orientation_checkpoint(text, integer) to authenticated;

-- Keep the existing function OID used by realtime policies and other callers.
create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_membership text := galaxy_operations.workspace_membership(v_user);
  v_status jsonb;
begin
  if v_membership is null then return false; end if;
  if v_membership = 'staff' or exists (
    select 1 from galaxy_operations.orientation_existing_members where user_id = v_user
  ) then return true; end if;
  v_status := public.galaxy_orientation_status();
  return v_status->>'track' is not null and v_status->>'film' is null;
end;
$$;

create or replace function public.galaxy_require_workspace()
returns void language plpgsql stable set search_path = '' as $$
declare path text := current_setting('request.path',true);
begin
  if current_user <> 'authenticated' or path in (
    '/rpc/galaxy_workspace_admitted','/rpc/get_application_status','/rpc/has_licensing_proof',
    '/rpc/my_workspace_application','/rpc/galaxy_orientation_status','/rpc/galaxy_orientation_checkpoint'
  ) then return; end if;
  if not public.galaxy_workspace_admitted() then
    raise insufficient_privilege using message = 'Your workspace access or onboarding is pending.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
