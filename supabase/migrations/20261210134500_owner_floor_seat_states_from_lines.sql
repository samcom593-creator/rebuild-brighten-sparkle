-- Sam 2026-12-10: "I pick states and it doesn't stick". The owner's state picker opened on the licence file,
-- which is empty for many agents, not on the states the seat actually dials. It now opens on: the states Sam set,
-- else the states in the seat's lines, else the licence.
CREATE OR REPLACE FUNCTION public.galaxy_owner_dialer_floor()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
               coalesce(l.states_by_owner,
                        (select array_agg(distinct substr(c, 3, 2) order by substr(c, 3, 2)) from unnest(l.campaigns) c
                          where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST'),
                        a.license_states, '{}'::text[]) as states,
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
