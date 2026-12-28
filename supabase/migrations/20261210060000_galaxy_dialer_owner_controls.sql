-- Galaxy Dialer: the owner controls every state and every seat from Team and leads.
-- Sam, 2026-12-09: "make sure it's easy for me to control what leads are on ... what leads type they're dialing".
--
-- 1. dialer_campaign_switches: the owner's wanted on/off per state. The Mac's floor-snapshot.py applies each row to
--    the dialer within a minute and stamps applied_at; until then the floor shows the state as "pending".
-- 2. dialer_agent_logins.states_by_owner: states the owner picked for a seat. When set, the seat dials exactly those
--    states and the roster sync leaves its campaigns alone. Empty = back to the licence list.

create table if not exists public.dialer_campaign_switches (
  campaign_id text primary key,
  wanted boolean not null,
  set_by uuid,
  set_at timestamptz not null default now(),
  applied_at timestamptz
);
alter table public.dialer_campaign_switches enable row level security;
revoke all on table public.dialer_campaign_switches from public, anon, authenticated;

alter table public.dialer_agent_logins add column if not exists states_by_owner text[];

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
    'campaigns', coalesce((
      select jsonb_agg(c || jsonb_build_object('pending', w.wanted) order by ord)
      from jsonb_array_elements(coalesce(snap.data->'campaigns', '[]'::jsonb)) with ordinality as e(c, ord)
      left join public.dialer_campaign_switches w on w.campaign_id = c->>'id' and w.applied_at is null
    ), '[]'::jsonb),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', s.user_id, 'name', s.name, 'mine', s.user_id = uid, 'dialer_user', s.dialer_user,
               'on', s.active, 'can_switch', s.owner_switch, 'campaigns', to_jsonb(s.campaigns), 'states', to_jsonb(s.states),
               'states_by_owner', s.states_by_owner is not null,
               'status', s.status, 'status_at', s.status_at, 'calls_today', s.calls_today, 'talk_today', s.talk_today,
               'access_sent_at', s.access_sent_at)
             order by s.owner_switch, s.name)
      from (
        select l.user_id, l.dialer_user, l.active, l.owner_switch, l.campaigns, l.access_sent_at, l.states_by_owner,
               coalesce(nullif(btrim(a.display_name), ''), p.full_name, 'Test seat (' || l.dialer_user || ')') as name,
               coalesce(l.states_by_owner, a.license_states, '{}'::text[]) as states,
               coalesce(st.status, 'offline') as status, st.status_at,
               (select count(*) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as calls_today,
               (select coalesce(sum(c.talk_seconds), 0) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as talk_today
        from public.dialer_agent_logins l
        left join lateral (select ag.* from public.agents ag where ag.user_id = l.user_id order by ag.created_at limit 1) a on true
        left join public.profiles p on p.id = a.profile_id
        left join public.dialer_agent_state st on st.dialer_user = l.dialer_user
        where l.user_id = uid or not exists (select 1 from public.user_roles r where r.user_id = l.user_id and r.role = 'admin')
      ) s), '[]'::jsonb));
end $function$;

-- Owner: switch one state's campaign on or off. The Mac applies it to the dialer within a minute.
create or replace function public.galaxy_owner_dialer_campaign(p_id text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_id text := upper(btrim(coalesce(p_id, '')));
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  if v_id !~ '^GX[A-Z]{2,4}$' then raise exception 'not a dialer campaign' using errcode = '22023'; end if;
  if not exists (select 1 from public.dialer_floor_snapshot s, jsonb_array_elements(coalesce(s.data->'campaigns', '[]'::jsonb)) c
                  where s.id = 1 and c->>'id' = v_id) then
    raise exception 'the dialer has no campaign %', v_id using errcode = '22023';
  end if;
  insert into public.dialer_campaign_switches (campaign_id, wanted, set_by, set_at, applied_at)
  values (v_id, coalesce(p_on, false), auth.uid(), now(), null)
  on conflict (campaign_id) do update set wanted = excluded.wanted, set_by = excluded.set_by, set_at = now(), applied_at = null;
  return public.galaxy_owner_dialer_floor();
end $function$;

-- Owner: the states one seat dials. Empty list = back to the licence list (the roster sync fills it in).
create or replace function public.galaxy_owner_dialer_seat_states(p_user_id uuid, p_states text[])
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_states text[];
  v_bad text;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select array_agg(distinct upper(btrim(s)) order by upper(btrim(s))) into v_states
    from unnest(coalesce(p_states, '{}'::text[])) s where btrim(s) <> '';
  if v_states is null then
    update public.dialer_agent_logins l set states_by_owner = null, updated_at = now() where l.user_id = p_user_id;
    return public.galaxy_owner_dialer_floor();
  end if;
  select s into v_bad from unnest(v_states) s
   where not exists (select 1 from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
                      where f.id = 1 and c->>'id' = 'GX' || s)
   limit 1;
  if v_bad is not null then raise exception 'no dialer campaign for state %', v_bad using errcode = '22023'; end if;
  update public.dialer_agent_logins l
     set states_by_owner = v_states,
         campaigns = (select array_agg('GX' || s) from unnest(v_states) s) || (case when 'GXTEST' = any (l.campaigns) then '{GXTEST}'::text[] else '{}'::text[] end),
         updated_at = now()
   where l.user_id = p_user_id;
  if not found then raise exception 'no dialer seat for that agent' using errcode = '22023'; end if;
  return public.galaxy_owner_dialer_floor();
end $function$;

revoke all on function public.galaxy_owner_dialer_floor() from public, anon;
revoke all on function public.galaxy_owner_dialer_campaign(text, boolean) from public, anon;
revoke all on function public.galaxy_owner_dialer_seat_states(uuid, text[]) from public, anon;
grant execute on function public.galaxy_owner_dialer_floor() to authenticated;
grant execute on function public.galaxy_owner_dialer_campaign(text, boolean) to authenticated;
grant execute on function public.galaxy_owner_dialer_seat_states(uuid, text[]) to authenticated;
