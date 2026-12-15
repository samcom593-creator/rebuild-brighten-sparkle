-- Owner floor reports attempts, posted applications, longer calls, and active agents without a seat.
create or replace function public.galaxy_owner_dialer_floor()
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
  return (
  with posted_apps as materialized (
    select coalesce(m.canonical_agent_id, p.agent_id) as agent_id, count(*) as apps
    from public.v_production_canonical p
    left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
    where p.posted_date = (now() at time zone 'America/Phoenix')::date
    group by 1
  )
  select jsonb_build_object(
    'attempts', case when v_fresh and jsonb_typeof(snap.data->'pulse'->'today') = 'object'
                  and (snap.taken_at at time zone 'America/New_York')::date = (now() at time zone 'America/New_York')::date
      then (select jsonb_build_object('dialed', coalesce(sum((v->>'dials')::bigint), 0),
              'veterans', coalesce(sum((v->>'dials')::bigint) filter (where k ~ '^GX[A-Z]{2}VET$'), 0))
            from jsonb_each(snap.data->'pulse'->'today') t(k, v))
      else null end,
    'unseated_agents', coalesce((
      select jsonb_agg(jsonb_build_object('agent_id', a.id, 'name', coalesce(nullif(btrim(a.display_name), ''), a.agent_code),
                        'apps_today', coalesce(p.apps, 0),
                        'has_portal_login', exists(select 1 from auth.users u where u.id = a.user_id))
                        order by a.display_name, a.id)
      from public.agents a
      left join posted_apps p on p.agent_id = a.id
      where a.status = 'active' and coalesce(a.canonical_agent_id, a.id) = a.id
        and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
        and not exists (select 1 from public.dialer_agent_logins l where l.user_id = a.user_id)
        and not exists (select 1 from public.user_roles r where r.user_id = a.user_id and r.role = 'admin')
    ), '[]'::jsonb),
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
               'talks_today', s.talks_today, 'talks_5m_today', s.talks_5m_today, 'apps_today', s.apps_today, 'sales_today', s.sales_today, 'callbacks_today', s.callbacks_today,
               'cut_today', s.cut_today, 'time_today', snap.data->'stats'->lower(s.dialer_user),
               'access_sent_at', s.access_sent_at)
             order by s.owner_switch, s.name)
      from (
        select l.user_id, l.dialer_user, l.active, l.owner_switch, l.campaigns, l.access_sent_at, l.states_by_owner, l.types_by_owner,
               coalesce(nullif(btrim(a.display_name), ''), p.full_name, 'Test seat (' || l.dialer_user || ')') as name,
               coalesce(l.states_by_owner,
                        (select array_agg(distinct substr(c, 3, 2) order by substr(c, 3, 2)) from unnest(l.campaigns) c
                          where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST'),
                        a.license_states, '{}'::text[]) as states,
               case when v_fresh and native.signed_in is null then 'offline'
                    else coalesce(native.status, st.status, 'offline') end as status,
               case when native.status is not null and native.status is distinct from st.status
                    then null else st.status_at end as status_at,
               k.calls_today, k.talk_today, k.talks_today, k.talks_5m_today, coalesce(pa.apps, 0) as apps_today, k.sales_today, k.callbacks_today, k.cut_today
        from public.dialer_agent_logins l
        -- Today's calls in one pass: a "talk" is a conversation of a minute or more; "cut" is a call that ended with
        -- no outcome (closed as ERI, or still open long after it began).
        left join lateral (
          select count(*) as calls_today,
                 coalesce(sum(c.talk_seconds), 0) as talk_today,
                 count(*) filter (where c.talk_seconds >= 60) as talks_today,
                 count(*) filter (where c.talk_seconds >= 300) as talks_5m_today,
                 count(*) filter (where c.status = 'SALE') as sales_today,
                 count(*) filter (where c.status = 'CALLBK') as callbacks_today,
                 count(*) filter (where c.status = 'ERI' or (c.status is null and c.created_at < now() - interval '45 minutes')) as cut_today
          from public.dialer_call_log c where c.dialer_user = l.dialer_user and c.created_at >= day_start
        ) k on true
        left join lateral (select ag.* from public.agents ag where ag.user_id = l.user_id order by ag.created_at limit 1) a on true
        left join public.profiles p on p.id = a.profile_id
        left join posted_apps pa on pa.agent_id = coalesce(a.canonical_agent_id, a.id)
        left join public.dialer_agent_state st on st.dialer_user = l.dialer_user
        left join lateral (
          select true as signed_in,
                 case upper(g->>'status') when 'READY' then 'ready' when 'WAIT' then 'ready'
                      when 'WAITING' then 'ready' when 'PAUSED' then 'paused'
                      when 'INCALL' then 'incall' when 'DISPO' then 'dispo' end as status
          from jsonb_array_elements(coalesce(snap.data->'agents', '[]'::jsonb)) g
          where v_fresh and lower(g->>'user') = lower(l.dialer_user)
          limit 1
        ) native on true
        where l.user_id = uid or not exists (select 1 from public.user_roles r where r.user_id = l.user_id and r.role = 'admin')
      ) s), '[]'::jsonb)));
end $function$;

revoke all on function public.galaxy_owner_dialer_floor() from public, anon;
grant execute on function public.galaxy_owner_dialer_floor() to authenticated;
