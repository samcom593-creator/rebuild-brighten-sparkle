-- Dial pulse (Sam 2026-12-11: "add the voicemail so they can at least see it's going through a voicemail ... if they can
-- visually see you went through a voicemail and it automatically keeps calling, I think that's better than these guys
-- thinking it takes that long").
-- The floor job (Mac, every minute) stores per campaign what the dialer did in the last 10 minutes under
-- dialer_floor_snapshot.data->'pulse': outcome kinds only (vm, na, bad, drop, live + the login that took it). No lead data.
-- This returns the caller's own campaign: the one their seat is signed in to, or p_campaign when it is one of their own
-- lines (the owner may read any). A live call is "you" when the caller's login took it, else "team"; other logins are
-- never returned.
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
  lines text[];
  snap jsonb;
  taken timestamptz;
  cid text;
  c jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  owner := public.is_owner();
  select coalesce(array_agg(distinct lower(l.dialer_user)), '{}'::text[]),
         coalesce(array_agg(distinct upper(x)) filter (where x is not null), '{}'::text[])
    into logins, lines
    from public.dialer_agent_logins l left join lateral unnest(l.campaigns) x on true
   where l.user_id = uid;
  select f.data, f.taken_at into snap, taken from public.dialer_floor_snapshot f where f.id = 1;
  if snap is null or taken < now() - interval '5 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;
  cid := upper(nullif(btrim(p_campaign), ''));
  if cid is not null and not owner and not (cid = any(lines)) then cid := null; end if;
  if cid is null then
    select upper(e ->> 'campaign') into cid
      from jsonb_array_elements(coalesce(snap -> 'agents', '[]'::jsonb)) e
     where lower(e ->> 'user') = any(logins) limit 1;
  end if;
  if cid is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  c := snap -> 'pulse' -> 'campaigns' -> cid;
  return jsonb_build_object(
    'ok', true, 'campaign', cid, 'taken_at', taken,
    'window_min', coalesce((snap -> 'pulse' ->> 'window_min')::int, 10),
    'dialed', coalesce((c ->> 'dialed')::int, 0),
    'vm', coalesce((c -> 'counts' ->> 'vm')::int, 0),
    'na', coalesce((c -> 'counts' ->> 'na')::int, 0),
    'bad', coalesce((c -> 'counts' ->> 'bad')::int, 0),
    'drop', coalesce((c -> 'counts' ->> 'drop')::int, 0),
    'you', coalesce((select sum(v::int) from jsonb_each_text(coalesce(c -> 'live_by_user', '{}'::jsonb)) j(k, v) where j.k = any(logins)), 0),
    'team', coalesce((c -> 'counts' ->> 'live')::int, 0)
            - coalesce((select sum(v::int) from jsonb_each_text(coalesce(c -> 'live_by_user', '{}'::jsonb)) j(k, v) where j.k = any(logins)), 0),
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
