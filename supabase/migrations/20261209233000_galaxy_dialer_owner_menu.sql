-- Galaxy Dialer: the owner's menu (Sam, 2026-12-09: "confirm leads are there give more of a menu and more options to
-- get my team on it im on 1 min still not 1 call").
--
-- He waited on an empty campaign with nothing on screen saying it was empty. This adds:
--   1. one snapshot row the Mac refreshes every minute (the dialer server only answers approved networks, so the
--      portal cannot ask it directly): leads per state, which campaigns are on, who is signed in;
--   2. what a seat holder may see: leads left in their own campaigns;
--   3. what the owner may see and do: every state, every seat, and a switch per agent.
-- Safe to run again.

create table if not exists public.dialer_floor_snapshot (
  id smallint primary key default 1 check (id = 1),
  data jsonb not null default '{}'::jsonb,
  taken_at timestamptz not null default now()
);
alter table public.dialer_floor_snapshot enable row level security;
revoke all on public.dialer_floor_snapshot from anon, authenticated, public;
comment on table public.dialer_floor_snapshot is
  'One row. The dialer''s own counts (leads per list, campaigns on, agents signed in), written by the Mac job galaxy-dialer/scripts/floor-snapshot.py every minute. Read only through the galaxy_*_dialer_* functions.';

alter table public.dialer_agent_logins add column if not exists owner_switch boolean not null default false;
alter table public.dialer_agent_logins add column if not exists access_sent_at timestamptz;
comment on column public.dialer_agent_logins.owner_switch is
  'True = the owner turns this seat on and off in the portal; the Mac seat sync keeps the login and campaigns current but never changes active.';
comment on column public.dialer_agent_logins.access_sent_at is
  'When the "how to get on" email went to this agent. Sent once, the first time the seat is on and has a campaign with leads.';

-- Leads left in the caller's own campaigns. Any seat holder.
create or replace function public.galaxy_my_dialer_leads()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  mine text[];
  snap public.dialer_floor_snapshot%rowtype;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  select l.campaigns into mine from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if mine is null then return jsonb_build_object('ok', false); end if;
  select * into snap from public.dialer_floor_snapshot where id = 1;
  return jsonb_build_object(
    'ok', true,
    'taken_at', snap.taken_at,
    'fresh', coalesce(snap.taken_at > now() - interval '5 minutes', false),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object('id', c->>'id', 'on', coalesce((c->>'active')::boolean, false),
                                          'leads', coalesce((c->>'total')::int, 0), 'ready', coalesce((c->>'dialable')::int, 0))
                       order by c->>'id')
      from jsonb_array_elements(coalesce(snap.data->'campaigns', '[]'::jsonb)) c
      where c->>'id' = any (mine)), '[]'::jsonb));
end $function$;

-- Everything the owner's menu shows.
create or replace function public.galaxy_owner_dialer_floor()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  snap public.dialer_floor_snapshot%rowtype;
  day_start timestamptz := date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix';
begin
  if uid is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select * into snap from public.dialer_floor_snapshot where id = 1;
  return jsonb_build_object(
    'taken_at', snap.taken_at,
    'fresh', coalesce(snap.taken_at > now() - interval '5 minutes', false),
    'campaigns', coalesce(snap.data->'campaigns', '[]'::jsonb),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', s.user_id, 'name', s.name, 'mine', s.user_id = uid, 'dialer_user', s.dialer_user,
               'on', s.active, 'can_switch', s.owner_switch, 'campaigns', to_jsonb(s.campaigns), 'states', to_jsonb(s.states),
               'status', s.status, 'status_at', s.status_at, 'calls_today', s.calls_today, 'talk_today', s.talk_today,
               'access_sent_at', s.access_sent_at)
             order by s.owner_switch, s.name)
      from (
        select l.user_id, l.dialer_user, l.active, l.owner_switch, l.campaigns, l.access_sent_at,
               coalesce(nullif(btrim(a.display_name), ''), p.full_name, 'Test seat (' || l.dialer_user || ')') as name,
               coalesce(a.license_states, '{}'::text[]) as states,
               coalesce(st.status, 'offline') as status, st.status_at,
               (select count(*) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as calls_today,
               (select coalesce(sum(c.talk_seconds), 0) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as talk_today
        from public.dialer_agent_logins l
        left join lateral (select ag.* from public.agents ag where ag.user_id = l.user_id order by ag.created_at limit 1) a on true
        left join public.profiles p on p.id = a.profile_id
        left join public.dialer_agent_state st on st.dialer_user = l.dialer_user
        -- the owner's other sign-ins share his seat: show his seat once
        where l.user_id = uid or not exists (select 1 from public.user_roles r where r.user_id = l.user_id and r.role = 'admin')
      ) s), '[]'::jsonb));
end $function$;

-- The owner's switch for one agent's seat. Only seats marked owner_switch can be moved here.
create or replace function public.galaxy_owner_dialer_seat(p_user_id uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  update public.dialer_agent_logins l set active = coalesce(p_on, false), updated_at = now()
   where l.user_id = p_user_id and l.owner_switch and l.active is distinct from coalesce(p_on, false);
  return public.galaxy_owner_dialer_floor();
end $function$;

revoke all on function public.galaxy_my_dialer_leads() from public, anon;
revoke all on function public.galaxy_owner_dialer_floor() from public, anon;
revoke all on function public.galaxy_owner_dialer_seat(uuid, boolean) from public, anon;
grant execute on function public.galaxy_my_dialer_leads() to authenticated;
grant execute on function public.galaxy_owner_dialer_floor() to authenticated;
grant execute on function public.galaxy_owner_dialer_seat(uuid, boolean) to authenticated;
