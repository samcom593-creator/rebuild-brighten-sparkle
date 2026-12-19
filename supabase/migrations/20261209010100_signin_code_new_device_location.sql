-- Lockdown 2 of 3 (Sam 2026-12-08): "There should be a verification code sent to new logins and new locations."
--
-- Every workspace sign-in (a Supabase auth session, JWT claim session_id) must be verified before PostgREST
-- or a workspace-gated edge function returns a single row. A session is verified when:
--   * the browser presents a device it verified by email code in the last 30 days AND signs in from the same
--     region (country + state) it verified from, or
--   * the person types the 6-digit code emailed to their account address (10 minutes, 5 tries).
-- The check lives in the PostgREST pre-request (public.galaxy_require_workspace), so a stolen password alone
-- opens nothing: the API refuses every read until the code is entered. Applicants not yet admitted to the
-- workspace are not asked (they cannot reach team data). Switch: system_settings login_verification_enabled.
-- Codes are created and checked by the login-guard edge function through the service-role functions below.

create schema if not exists galaxy_operations;

create table if not exists galaxy_operations.login_session_verifications (
  session_id uuid primary key,
  user_id uuid not null,
  verified_at timestamptz not null default now(),
  method text not null check (method in ('code','trusted_device')),
  device_hash text,
  location text,
  ip text
);
create index if not exists login_session_verifications_user_idx
  on galaxy_operations.login_session_verifications (user_id, verified_at desc);

create table if not exists galaxy_operations.login_trusted_devices (
  user_id uuid not null,
  device_hash text not null,
  location text not null,
  first_verified_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ip text,
  user_agent text,
  primary key (user_id, device_hash, location)
);

create table if not exists galaxy_operations.login_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  session_id uuid not null,
  code_hash text not null,
  device_hash text not null,
  location text not null,
  location_label text,
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  attempts integer not null default 0,
  consumed_at timestamptz,
  email_id text
);
create index if not exists login_challenges_session_idx on galaxy_operations.login_challenges (session_id, created_at desc);
create index if not exists login_challenges_user_idx on galaxy_operations.login_challenges (user_id, created_at desc);

-- Machine accounts that sign in without a person (none today). Owner-managed only.
create table if not exists galaxy_operations.login_verification_exempt (
  user_id uuid primary key,
  reason text not null,
  added_at timestamptz not null default now()
);

alter table galaxy_operations.login_session_verifications enable row level security;
alter table galaxy_operations.login_trusted_devices enable row level security;
alter table galaxy_operations.login_challenges enable row level security;
alter table galaxy_operations.login_verification_exempt enable row level security;
revoke all on galaxy_operations.login_session_verifications, galaxy_operations.login_trusted_devices,
  galaxy_operations.login_challenges, galaxy_operations.login_verification_exempt from public, anon, authenticated;

insert into public.system_settings (key, value) values ('login_verification_enabled', 'true')
on conflict (key) do nothing;

-- Is the caller's current session cleared to read workspace data?
create or replace function public.galaxy_session_verified()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select auth.uid() is null
    or coalesce((select s.value from public.system_settings s where s.key = 'login_verification_enabled'), 'true') = 'false'
    or exists (select 1 from galaxy_operations.login_verification_exempt e where e.user_id = auth.uid())
    or exists (
      select 1 from galaxy_operations.login_session_verifications v
      where v.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
        and v.user_id = auth.uid());
$$;
revoke execute on function public.galaxy_session_verified() from public, anon;
grant execute on function public.galaxy_session_verified() to authenticated, service_role;

-- Start (or resume) the check for one session. Called by login-guard with the service role only.
-- p_code_hash is sha256(user:session:code) of a fresh code; it is stored only when a new email must go out.
create or replace function galaxy_operations.login_guard_begin(
  p_user uuid, p_session uuid, p_device_hash text, p_location text, p_location_label text,
  p_ip text, p_user_agent text, p_code_hash text, p_resend boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  ch galaxy_operations.login_challenges%rowtype;
  recent integer;
  admitted boolean;
  prev_claims text;
  prev_sub text;
begin
  if p_user is null or p_session is null or coalesce(p_device_hash, '') = '' then
    raise exception 'login_guard_begin: user, session and device are required' using errcode = '22023';
  end if;
  if exists (select 1 from galaxy_operations.login_session_verifications v where v.session_id = p_session and v.user_id = p_user) then
    return jsonb_build_object('status', 'verified', 'method', 'already');
  end if;
  if coalesce((select s.value from public.system_settings s where s.key = 'login_verification_enabled'), 'true') = 'false'
     or exists (select 1 from galaxy_operations.login_verification_exempt e where e.user_id = p_user) then
    return jsonb_build_object('status', 'not_required');
  end if;
  -- Applicants waiting for team access never reach team data; ask once they are admitted. Uses the same
  -- admission rule as the pre-request gate, evaluated as the person (claims are local to this transaction).
  prev_claims := current_setting('request.jwt.claims', true);
  prev_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  admitted := coalesce(public.galaxy_workspace_admitted(), false);
  perform set_config('request.jwt.claims', coalesce(prev_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(prev_sub, ''), true);
  if not admitted then
    return jsonb_build_object('status', 'not_required');
  end if;

  -- Known device in a known region, verified by code within 30 days: no email.
  update galaxy_operations.login_trusted_devices t
     set last_seen_at = now(), ip = p_ip, user_agent = left(p_user_agent, 300)
   where t.user_id = p_user and t.device_hash = p_device_hash and t.location = p_location
     and t.last_verified_at > now() - interval '30 days';
  if found then
    insert into galaxy_operations.login_session_verifications (session_id, user_id, method, device_hash, location, ip)
    values (p_session, p_user, 'trusted_device', p_device_hash, p_location, p_ip)
    on conflict (session_id) do nothing;
    return jsonb_build_object('status', 'verified', 'method', 'trusted_device');
  end if;

  select * into ch from galaxy_operations.login_challenges c
   where c.session_id = p_session and c.user_id = p_user and c.consumed_at is null
     and c.expires_at > now() and c.attempts < 5
   order by c.created_at desc limit 1;
  if found and (not p_resend or ch.created_at > now() - interval '45 seconds') then
    return jsonb_build_object('status', 'code_required', 'challenge_id', ch.id, 'send', false,
      'expires_at', ch.expires_at, 'location_label', ch.location_label);
  end if;

  select count(*) into recent from galaxy_operations.login_challenges c
   where c.user_id = p_user and c.created_at > now() - interval '15 minutes';
  if recent >= 5 then
    return jsonb_build_object('status', 'rate_limited', 'retry_after_seconds', 900);
  end if;
  if coalesce(p_code_hash, '') = '' then
    raise exception 'login_guard_begin: a code hash is required to send a code' using errcode = '22023';
  end if;

  -- One live code per session: a resend retires the previous one.
  update galaxy_operations.login_challenges c set consumed_at = now()
   where c.session_id = p_session and c.user_id = p_user and c.consumed_at is null;
  insert into galaxy_operations.login_challenges
    (user_id, session_id, code_hash, device_hash, location, location_label, ip, user_agent)
  values (p_user, p_session, p_code_hash, p_device_hash, p_location, left(p_location_label, 120), p_ip, left(p_user_agent, 300))
  returning * into ch;
  return jsonb_build_object('status', 'code_required', 'challenge_id', ch.id, 'send', true,
    'expires_at', ch.expires_at, 'location_label', ch.location_label);
end $$;

-- Check a typed code. Trusts the device + region for 30 days on success.
create or replace function galaxy_operations.login_guard_verify(
  p_user uuid, p_session uuid, p_challenge uuid, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare ch galaxy_operations.login_challenges%rowtype;
begin
  select * into ch from galaxy_operations.login_challenges c
   where c.id = p_challenge and c.user_id = p_user and c.session_id = p_session
   for update;
  if not found or ch.consumed_at is not null then
    return jsonb_build_object('status', 'expired');
  end if;
  if ch.expires_at <= now() or ch.attempts >= 5 then
    return jsonb_build_object('status', 'expired');
  end if;
  update galaxy_operations.login_challenges c set attempts = c.attempts + 1 where c.id = ch.id;
  if ch.code_hash is distinct from p_code_hash then
    return jsonb_build_object('status', 'wrong_code', 'attempts_left', greatest(0, 4 - ch.attempts));
  end if;
  update galaxy_operations.login_challenges c set consumed_at = now() where c.id = ch.id;
  insert into galaxy_operations.login_session_verifications (session_id, user_id, method, device_hash, location, ip)
  values (p_session, p_user, 'code', ch.device_hash, ch.location, ch.ip)
  on conflict (session_id) do nothing;
  insert into galaxy_operations.login_trusted_devices (user_id, device_hash, location, ip, user_agent)
  values (p_user, ch.device_hash, ch.location, ch.ip, ch.user_agent)
  on conflict (user_id, device_hash, location) do update
    set last_verified_at = now(), last_seen_at = now(), ip = excluded.ip, user_agent = excluded.user_agent;
  return jsonb_build_object('status', 'verified', 'method', 'code');
end $$;

revoke execute on function galaxy_operations.login_guard_begin(uuid, uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated;
revoke execute on function galaxy_operations.login_guard_verify(uuid, uuid, uuid, text) from public, anon, authenticated;
grant usage on schema galaxy_operations to service_role;
grant execute on function galaxy_operations.login_guard_begin(uuid, uuid, text, text, text, text, text, text, boolean) to service_role;
grant execute on function galaxy_operations.login_guard_verify(uuid, uuid, uuid, text) to service_role;

-- Service-role wrappers in public so the edge function can reach them through PostgREST.
create or replace function public.login_guard_begin(
  p_user uuid, p_session uuid, p_device_hash text, p_location text, p_location_label text,
  p_ip text, p_user_agent text, p_code_hash text, p_resend boolean default false)
returns jsonb language sql security definer set search_path to '' as $$
  select galaxy_operations.login_guard_begin(p_user, p_session, p_device_hash, p_location, p_location_label,
    p_ip, p_user_agent, p_code_hash, p_resend);
$$;
create or replace function public.login_guard_verify(p_user uuid, p_session uuid, p_challenge uuid, p_code_hash text)
returns jsonb language sql security definer set search_path to '' as $$
  select galaxy_operations.login_guard_verify(p_user, p_session, p_challenge, p_code_hash);
$$;
revoke execute on function public.login_guard_begin(uuid, uuid, text, text, text, text, text, text, boolean) from public, anon, authenticated;
revoke execute on function public.login_guard_verify(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.login_guard_begin(uuid, uuid, text, text, text, text, text, text, boolean) to service_role;
grant execute on function public.login_guard_verify(uuid, uuid, uuid, text) to service_role;

-- The pre-request gate: admitted workspace sessions must be verified before any read or write.
do $patch$
declare def text := pg_get_functiondef('public.galaxy_require_workspace()'::regprocedure);
begin
  if def not like '%GALAXY_SIGNIN_CODE%' then
    def := replace(def,
      $a$'/rpc/galaxy_free_sales_course','/rpc/galaxy_sales_lesson_checkpoint','/rpc/galaxy_submit_sales_quiz'$a$,
      $a$'/rpc/galaxy_free_sales_course','/rpc/galaxy_sales_lesson_checkpoint','/rpc/galaxy_submit_sales_quiz',
    '/rpc/galaxy_session_verified'$a$);
    def := replace(def,
      $a$raise insufficient_privilege using message='Your application is awaiting team access.';
  end if;$a$,
      $a$raise insufficient_privilege using message='Your application is awaiting team access.';
  end if;
  if not public.galaxy_session_verified() then
    raise insufficient_privilege using message='Enter the sign-in code we emailed you.', hint='GALAXY_SIGNIN_CODE';
  end if;$a$);
    if def not like '%GALAXY_SIGNIN_CODE%' or def not like '%/rpc/galaxy_session_verified%' then
      raise exception 'galaxy_require_workspace body changed; patch by hand';
    end if;
    execute def;
  end if;
end $patch$;

-- Housekeeping: verifications for sessions that no longer exist, old challenges, stale devices.
create or replace function galaxy_operations.login_guard_prune()
returns void language sql security definer set search_path to '' as $$
  delete from galaxy_operations.login_session_verifications v
   where v.verified_at < now() - interval '1 day'
     and not exists (select 1 from auth.sessions s where s.id = v.session_id);
  delete from galaxy_operations.login_challenges c where c.created_at < now() - interval '90 days';
  delete from galaxy_operations.login_trusted_devices t where t.last_seen_at < now() - interval '120 days';
$$;
revoke execute on function galaxy_operations.login_guard_prune() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'galaxy-login-guard-prune';
select cron.schedule('galaxy-login-guard-prune', '37 10 * * *', 'select galaxy_operations.login_guard_prune()');
