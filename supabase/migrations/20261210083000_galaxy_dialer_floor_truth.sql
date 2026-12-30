-- Team and leads tells the truth about who is signed in, and seats never carry a retired all-in-one state line.
-- 1. A seat's status comes from dialer_agent_state (written by the agent page). When the floor snapshot is fresh and the
--    dialer's own signed-in list does not have that login, the seat is offline whatever the stale row says.
-- 2. galaxy_owner_dialer_seat_states: once a state has typed lines (GXTXVET...), the old GXTX line is left out.
create or replace function public.galaxy_owner_dialer_floor()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  snap public.dialer_floor_snapshot%rowtype;
  v_fresh boolean;
  day_start timestamptz := date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix';
begin
  if uid is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select * into snap from public.dialer_floor_snapshot where id = 1;
  v_fresh := coalesce(snap.taken_at > now() - interval '5 minutes', false);
  return jsonb_build_object(
    'taken_at', snap.taken_at,
    'fresh', v_fresh,
    'campaigns', coalesce((
      select jsonb_agg(c || jsonb_build_object('pending', w.wanted) order by ord)
      from jsonb_array_elements(coalesce(snap.data->'campaigns', '[]'::jsonb)) with ordinality as e(c, ord)
      left join public.dialer_campaign_switches w on w.campaign_id = c->>'id' and w.applied_at is null
    ), '[]'::jsonb),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', s.user_id, 'name', s.name, 'mine', s.user_id = uid, 'dialer_user', s.dialer_user,
               'on', s.active, 'can_switch', s.owner_switch, 'campaigns', to_jsonb(s.campaigns), 'states', to_jsonb(s.states),
               'states_by_owner', s.states_by_owner is not null, 'types', to_jsonb(s.types_by_owner),
               'status', s.status, 'status_at', s.status_at, 'calls_today', s.calls_today, 'talk_today', s.talk_today,
               'access_sent_at', s.access_sent_at)
             order by s.owner_switch, s.name)
      from (
        select l.user_id, l.dialer_user, l.active, l.owner_switch, l.campaigns, l.access_sent_at, l.states_by_owner, l.types_by_owner,
               coalesce(nullif(btrim(a.display_name), ''), p.full_name, 'Test seat (' || l.dialer_user || ')') as name,
               coalesce(l.states_by_owner, a.license_states, '{}'::text[]) as states,
               case when v_fresh and not exists (select 1 from jsonb_array_elements(coalesce(snap.data->'agents', '[]'::jsonb)) g
                                                  where lower(g->>'user') = lower(l.dialer_user))
                    then 'offline' else coalesce(st.status, 'offline') end as status,
               st.status_at,
               (select count(*) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as calls_today,
               (select coalesce(sum(c.talk_seconds), 0) from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start) as talk_today
        from public.dialer_agent_logins l
        left join lateral (select ag.* from public.agents ag where ag.user_id = l.user_id order by ag.created_at limit 1) a on true
        left join public.profiles p on p.id = a.profile_id
        left join public.dialer_agent_state st on st.dialer_user = l.dialer_user
        where l.user_id = uid or not exists (select 1 from public.user_roles r where r.user_id = l.user_id and r.role = 'admin')
      ) s), '[]'::jsonb));
end $function$;

create or replace function public.galaxy_owner_dialer_seat_states(p_user_id uuid, p_states text[], p_types text[] default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_states text[];
  v_types text[];
  v_camps text[];
  v_bad text;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select array_agg(distinct upper(btrim(s)) order by upper(btrim(s))) into v_states
    from unnest(coalesce(p_states, '{}'::text[])) s where btrim(s) <> '';
  select array_agg(distinct upper(btrim(t)) order by upper(btrim(t))) into v_types
    from unnest(coalesce(p_types, '{}'::text[])) t where btrim(t) <> '';
  if v_states is null then
    update public.dialer_agent_logins l set states_by_owner = null, types_by_owner = null, updated_at = now() where l.user_id = p_user_id;
    return public.galaxy_owner_dialer_floor();
  end if;
  select s into v_bad from unnest(v_states) s where s !~ '^[A-Z]{2}$' limit 1;
  if v_bad is not null then raise exception 'not a state: %', v_bad using errcode = '22023'; end if;
  select s into v_bad from unnest(v_states) s
   where not exists (select 1 from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
                      where f.id = 1 and c->>'id' ~ ('^GX' || s || '([A-Z]{3})?$'))
   limit 1;
  if v_bad is not null then raise exception 'no dialer campaign for state %', v_bad using errcode = '22023'; end if;
  with all_c as (
    select c->>'id' as id from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
     where f.id = 1 and c->>'id' ~ '^GX[A-Z]{2}([A-Z]{3})?$' and substr(c->>'id', 3, 2) = any (v_states)
  ), typed_states as (select distinct substr(id, 3, 2) as st from all_c where length(id) = 7)
  select array_agg(id order by id) into v_camps
    from all_c
   where (length(id) = 7 and (v_types is null or substr(id, 5, 3) = any (v_types)))
      or (length(id) = 4 and substr(id, 3, 2) not in (select st from typed_states));
  update public.dialer_agent_logins l
     set states_by_owner = v_states, types_by_owner = v_types,
         campaigns = coalesce(v_camps, '{}'::text[]) || (case when 'GXTEST' = any (l.campaigns) then '{GXTEST}'::text[] else '{}'::text[] end),
         updated_at = now()
   where l.user_id = p_user_id;
  if not found then raise exception 'no dialer seat for that agent' using errcode = '22023'; end if;
  return public.galaxy_owner_dialer_floor();
end $function$;
