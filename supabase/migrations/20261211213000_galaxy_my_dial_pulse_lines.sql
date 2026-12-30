-- Sam 2026-12-11 13:30: "Put [it] in place so this never happens again ... they [don't] switch what states they target. It
-- should also always target those states. But what they can do is change what they're calling, final expense, veterans."
-- galaxy_my_dial_pulse now also returns the caller's own lines (every campaign on their seat) with today's results from
-- the floor job (dials, real conversations, drops since midnight Eastern; live in the last 10 minutes) and ready leads.
-- The dial page starts each lead type on the best of the agent's states and, between calls, moves an agent who has had
-- no live person for 10 minutes to another of their states. Works signed in or not (the start screen needs the lines).
create or replace function public.galaxy_my_dial_pulse(p_campaign text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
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
           'ready', coalesce((k.v ->> 'dialable')::int, 0),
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
end $$;
revoke all on function public.galaxy_my_dial_pulse(text) from public, anon;
grant execute on function public.galaxy_my_dial_pulse(text) to authenticated;
