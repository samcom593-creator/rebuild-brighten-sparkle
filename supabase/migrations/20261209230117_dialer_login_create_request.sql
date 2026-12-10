-- Owner taps an agent's name in Lead Manager -> "Create dialer login" (Sam 2026-12-09).
-- The site only records the request. The Mac (readymode-bot/scripts/rm-personal-logins.py requests, launchd every
-- minute) makes the ReadyMode user named after the agent, copies a working agent's permissions and playlists, and
-- parks it OFF. It goes on only when Sam flips the Dialer switch (his rule: nobody dials until he names them).

create table if not exists galaxy_operations.dialer_login_requests (
  id bigserial primary key,
  user_id uuid not null,
  agent_id uuid not null,
  person text not null,
  requested_by uuid,
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'working', 'done', 'failed')),
  detail text,
  rm_user_id integer,
  done_at timestamptz
);
create unique index if not exists dialer_login_requests_one_open
  on galaxy_operations.dialer_login_requests (user_id) where status in ('pending', 'working');
alter table galaxy_operations.dialer_login_requests enable row level security;
revoke all on galaxy_operations.dialer_login_requests from anon, authenticated;

-- The agent row for a Galaxy login: the canonical one first, like the switch page.
create or replace function galaxy_operations.dialer_login_agent(p_user_id uuid)
returns table (agent_id uuid, display_name text, licensed boolean)
language sql stable security definer set search_path to ''
as $$
  select a.id, a.display_name, a.license_status::text = 'licensed'
    from public.agents a
   where a.user_id = p_user_id and a.is_deactivated is not true
   order by (a.canonical_agent_id is null) desc, a.created_at
   limit 1;
$$;
revoke all on function galaxy_operations.dialer_login_agent(uuid) from public, anon, authenticated;

-- What the owner sees under the name: the login (if any), or where a create request stands.
create or replace function public.dialer_login_status(p_user_id uuid)
returns jsonb
language plpgsql stable security definer set search_path to ''
as $$
declare v_agent record; v_login jsonb; v_req jsonb;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  select * into v_agent from galaxy_operations.dialer_login_agent(p_user_id);
  select jsonb_build_object('uid', d.rm_user_id, 'name', d.rm_name, 'allowed', d.allowed, 'actual', d.actual)
    into v_login
    from galaxy_operations.dialer_access d
    join public.readymode_agent_aliases al on al.agent_raw = lower(btrim(d.rm_name)) and al.person_type = 'agent'
    join public.agents a on a.id = al.agent_id
   where a.user_id = p_user_id and not d.is_system
   order by d.allowed desc, d.rm_user_id desc
   limit 1;
  select jsonb_build_object('status', r.status, 'detail', r.detail, 'requested_at', r.requested_at, 'done_at', r.done_at)
    into v_req
    from galaxy_operations.dialer_login_requests r
   where r.user_id = p_user_id
   order by r.requested_at desc
   limit 1;
  return jsonb_build_object(
    'agent', v_agent.agent_id is not null,
    'name', v_agent.display_name,
    'licensed', coalesce(v_agent.licensed, false),
    'login', v_login,
    'request', v_req);
end $$;
revoke all on function public.dialer_login_status(uuid) from public, anon;
grant execute on function public.dialer_login_status(uuid) to authenticated;

create or replace function public.dialer_login_request(p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_status jsonb;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  v_status := public.dialer_login_status(p_user_id);
  if not (v_status->>'agent')::boolean then return jsonb_build_object('ok', false, 'reason', 'no_agent'); end if;
  if not (v_status->>'licensed')::boolean then return jsonb_build_object('ok', false, 'reason', 'not_licensed'); end if;
  if v_status->'login' is not null and v_status->'login' <> 'null'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'has_login', 'login', v_status->'login');
  end if;
  insert into galaxy_operations.dialer_login_requests (user_id, agent_id, person, requested_by)
  select p_user_id, x.agent_id, x.display_name, auth.uid() from galaxy_operations.dialer_login_agent(p_user_id) x
  on conflict do nothing;
  return jsonb_build_object('ok', true, 'status', public.dialer_login_status(p_user_id));
end $$;
revoke all on function public.dialer_login_request(uuid) from public, anon;
grant execute on function public.dialer_login_request(uuid) to authenticated;
