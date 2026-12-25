-- Native campaign inventory is not the same as consumer-local calling eligibility.
-- Keep the full assigned lane list, including a closed current lane, so a
-- Ready agent can move to another open lane without interrupting a live call.
-- Shared national and test lanes continue to use native per-lead filtering.
create or replace function galaxy_operations.campaign_ready_now(p_id text,p_ready integer)
returns integer language sql stable security definer set search_path='' as $$
  select case when p_id ~ '^GX[A-Z]{2}([A-Z]{3})?$'
     and exists (select from public.us_state_timezones z where z.state=substr(p_id,3,2))
     and not exists (select from public.lead_calling_window(substr(p_id,3,2),'') w where w.callable)
     then 0 else greatest(coalesce(p_ready,0),0) end
$$;
revoke all on function galaxy_operations.campaign_ready_now(text,integer) from public,anon,authenticated;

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
                                          'leads', coalesce((c->>'total')::int, 0), 'ready', galaxy_operations.campaign_ready_now(c->>'id', coalesce((c->>'dialable')::int, 0)))
                       order by c->>'id')
      from jsonb_array_elements(coalesce(snap.data->'campaigns', '[]'::jsonb)) c
      where c->>'id' = any (mine)), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.galaxy_my_dial_pulse(p_campaign text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  owner boolean;
  logins text[];
  seat text[];
  snap jsonb;
  taken timestamptz;
  cid text;
  c jsonb;
  mine_live int;
  lines jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  owner := public.is_owner();
  select coalesce(array_agg(distinct lower(l.dialer_user)), '{}'::text[]),
         coalesce(array_agg(distinct upper(x)) filter (where x is not null), '{}'::text[])
    into logins, seat
    from public.dialer_agent_logins l left join lateral unnest(l.campaigns) x on true
   where l.user_id = uid;
  select f.data, f.taken_at into snap, taken from public.dialer_floor_snapshot f where f.id = 1;
  if snap is null or taken < now() - interval '5 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale', 'lines', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id,
           'on', coalesce((k.v ->> 'active')::boolean, false),
           'ready', galaxy_operations.campaign_ready_now(s.id, coalesce((k.v ->> 'dialable')::int, 0)),
           'dials', coalesce((snap -> 'pulse' -> 'today' -> s.id ->> 'dials')::int, 0),
           'live', coalesce((snap -> 'pulse' -> 'today' -> s.id ->> 'live')::int, 0),
           'drops', coalesce((snap -> 'pulse' -> 'today' -> s.id ->> 'drops')::int, 0),
           'dialed10', coalesce((snap -> 'pulse' -> 'campaigns' -> s.id ->> 'dialed')::int, 0),
           'live10', coalesce((snap -> 'pulse' -> 'campaigns' -> s.id -> 'counts' ->> 'live')::int, 0)
         ) order by s.id), '[]'::jsonb)
    into lines
    from unnest(seat) s(id)
    left join lateral (select e as v from jsonb_array_elements(coalesce(snap -> 'campaigns', '[]'::jsonb)) e where upper(e ->> 'id') = s.id limit 1) k on true
   where s.id <> 'GXTEST';
  cid := upper(nullif(btrim(p_campaign), ''));
  if cid is not null and not owner and not (cid = any(seat)) then cid := null; end if;
  if cid is null then
    select upper(e ->> 'campaign') into cid
      from jsonb_array_elements(coalesce(snap -> 'agents', '[]'::jsonb)) e
     where lower(e ->> 'user') = any(logins) limit 1;
  end if;
  if cid is null then return jsonb_build_object('ok', true, 'campaign', null, 'lines', lines, 'taken_at', taken); end if;
  -- A Ready client can still be signed into the lane that this seat just lost.
  -- Report only its own active session marker and stocked, licensed successors.
  -- The deployed mover waits for native logout before opening the new lane.
  if not owner and not (cid = any(seat)) then
    if cid !~ '^GX[A-Z]{2}[A-Z]{3}$'
       or cid is distinct from upper(nullif(btrim(p_campaign), '')) then
      return jsonb_build_object('ok', true, 'campaign', null, 'lines', lines, 'taken_at', taken);
    end if;
    select coalesce(jsonb_agg(candidate.v order by candidate.v ->> 'id'), '[]'::jsonb)
      into lines
      from jsonb_array_elements(lines) candidate(v)
     where (candidate.v ->> 'id') ~ '^GX[A-Z]{2}[A-Z]{3}$'
       and substr(candidate.v ->> 'id', 3, 2) <> 'US'
       and substr(candidate.v ->> 'id', 5) = substr(cid, 5)
       and (candidate.v ->> 'on')::boolean
       and (candidate.v ->> 'ready')::int > 0
       and exists (
         select 1 from public.dialer_agent_logins l
         join public.agents a on a.user_id = l.user_id
          where l.user_id = uid and l.active and l.owner_switch
            and a.license_status = 'licensed'
            and substr(candidate.v ->> 'id', 3, 2) = any(a.license_states)
            and (l.states_by_owner is null or substr(candidate.v ->> 'id', 3, 2) = any(l.states_by_owner))
            and (candidate.v ->> 'id') = any(l.campaigns)
       );
    return jsonb_build_object(
      'ok', true, 'campaign', cid, 'taken_at', taken,
      'lines', lines || jsonb_build_array(jsonb_build_object(
        'id', cid, 'on', false, 'ready', 0, 'dials', 0, 'live', 0,
        'drops', 0, 'dialed10', 0, 'live10', 0
      ))
    );
  end if;
  c := snap -> 'pulse' -> 'campaigns' -> cid;
  mine_live := coalesce((select sum(v::int) from jsonb_each_text(coalesce(c -> 'live_by_user', '{}'::jsonb)) j(k, v) where j.k = any(logins)), 0);
  return jsonb_build_object(
    'ok', true, 'campaign', cid, 'taken_at', taken, 'lines', lines,
    'status', (select upper(e ->> 'status') from jsonb_array_elements(coalesce(snap -> 'agents', '[]'::jsonb)) e
                where lower(e ->> 'user') = any(logins) limit 1),
    'window_min', coalesce((snap -> 'pulse' ->> 'window_min')::int, 10),
    'dialed', coalesce((c ->> 'dialed')::int, 0),
    'vm', coalesce((c -> 'counts' ->> 'vm')::int, 0),
    'na', coalesce((c -> 'counts' ->> 'na')::int, 0),
    'bad', coalesce((c -> 'counts' ->> 'bad')::int, 0),
    'drop', coalesce((c -> 'counts' ->> 'drop')::int, 0),
    'you', mine_live,
    'team', coalesce((c -> 'counts' ->> 'live')::int, 0) - mine_live,
    'last_at', nullif((c ->> 'last_at')::bigint, 0),
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('at', (e ->> 'at')::bigint,
               'k', case when e ->> 'k' = 'live' then case when lower(e ->> 'u') = any(logins) then 'you' else 'team' end else e ->> 'k' end)
             order by (e ->> 'at')::bigint desc)
      from jsonb_array_elements(coalesce(c -> 'recent', '[]'::jsonb)) e), '[]'::jsonb)
  );
end $function$;
