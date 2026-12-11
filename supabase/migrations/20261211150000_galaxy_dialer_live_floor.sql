-- Galaxy Dialer live floor (Sam, 2026-12-11): "if it says they're actively on a call, I should be able to see what
-- state ... transfer to rep, or transfer the call myself and remove the agent and take over the call ... all managers or
-- uplines should be able to see their downlines ... live join a call and listen to everything."
--
-- Who may supervise a seat: the owner (every seat), and any agent whose downline holds that seat's agent.
-- The dialer work itself (listen, talk, take over, ring a rep, step the agent off) runs in the dialer-supervise edge
-- function with the dialer's API user; these functions only say who may do it and what the floor looks like.
-- Proven on the live dialer 2026-12-11 with the pool test seat: listen-in audio reached a browser listen phone, and a
-- take over rang that phone into the call, stepped the agent off and left the caller talking to the watcher.

-- Each supervisor's own listen phone: a dialer extension the site registers in the browser (never the seat's own phone,
-- so listening never touches the supervisor's own dialer line). Written only by the edge function (service role).
create table if not exists public.dialer_listen_phones (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ext text not null unique check (ext ~ '^[0-9]{3,8}$'),
  secret text not null,
  created_at timestamptz not null default now()
);
alter table public.dialer_listen_phones enable row level security;
revoke all on public.dialer_listen_phones from anon, authenticated;

-- Every listen, talk, take over and transfer, for the owner's record.
create table if not exists public.dialer_supervise_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid not null,
  action text not null,
  dialer_user text,
  detail text,
  ok boolean not null
);
create index if not exists dialer_supervise_log_at_idx on public.dialer_supervise_log (at desc);
alter table public.dialer_supervise_log enable row level security;
revoke all on public.dialer_supervise_log from anon, authenticated;

-- May the signed-in user supervise this seat? With no seat: may they supervise anyone at all?
create or replace function public.galaxy_dialer_can_supervise(p_dialer_user text default null)
returns boolean
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then return false; end if;
  if public.is_owner() then return true; end if;
  -- my_downline_agent_ids() lists the caller too (the tree starts at its root): only someone else makes an upline.
  if p_dialer_user is null then
    return exists (select 1 from public.my_downline_agent_ids() d join public.agents a on a.id = d.agent_id
                   where a.user_id is distinct from uid);
  end if;
  return exists (
    select 1
    from public.dialer_agent_logins l
    join public.agents a on a.user_id = l.user_id
    where lower(l.dialer_user) = lower(p_dialer_user)
      and l.user_id <> uid
      and a.id in (select d.agent_id from public.my_downline_agent_ids() d)
  );
end $$;
revoke all on function public.galaxy_dialer_can_supervise(text) from public, anon;
grant execute on function public.galaxy_dialer_can_supervise(text) to authenticated;

-- The seats the signed-in user may supervise, as they stand now: who is signed in (the floor snapshot, every minute)
-- joined with each seat's live call state (pushed by the dialer on every call). The state shown is the caller's state on
-- a live call, else the state of the campaign the seat is dialing.
create or replace function public.galaxy_dialer_live_floor()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
  owner boolean;
  mine uuid[];
  snap jsonb;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  owner := public.is_owner();
  -- The tree starts at the caller's own row: leave it out, so a plain agent is not an upline of themselves.
  select coalesce(array_agg(d.agent_id), '{}'::uuid[]) into mine
    from public.my_downline_agent_ids() d join public.agents a on a.id = d.agent_id
   where a.user_id is distinct from uid;
  if not owner and cardinality(mine) = 0 then
    return jsonb_build_object('can_supervise', false, 'owner', false, 'seats', '[]'::jsonb);
  end if;
  select case when f.taken_at > now() - interval '5 minutes' then f.data -> 'agents' else '[]'::jsonb end
    into snap from public.dialer_floor_snapshot f where f.id = 1;

  return jsonb_build_object('can_supervise', true, 'owner', owner, 'seats', coalesce((
    with signed as (
      select lower(e ->> 'user') as dialer_user, upper(coalesce(e ->> 'campaign', '')) as campaign,
             upper(coalesce(e ->> 'status', '')) as snap_status
      from jsonb_array_elements(coalesce(snap, '[]'::jsonb)) e
    ), live as (
      select lower(s.dialer_user) as dialer_user, s.status, s.updated_at, s.call_started_at, s.lead
      from public.dialer_agent_state s
      where s.updated_at > now() - interval '10 minutes' and s.status <> 'offline'
    ), seats as (
      select coalesce(g.dialer_user, l.dialer_user) as dialer_user, g.campaign, g.snap_status,
             l.status, l.updated_at, l.call_started_at, l.lead
      from signed g full join live l on l.dialer_user = g.dialer_user
    ), shaped as (
      select x.dialer_user,
             coalesce(nullif(btrim(a.display_name), ''), x.dialer_user) as name,
             coalesce(x.status, case x.snap_status
               when 'INCALL' then 'incall' when 'READY' then 'ready' when 'QUEUE' then 'ready' when 'CLOSER' then 'ready'
               when 'DISPO' then 'dispo' when 'DEAD' then 'dead' else 'paused' end) as status,
             x.call_started_at,
             case when x.status in ('incall', 'dispo', 'dead') then upper(nullif(btrim(x.lead ->> 'state'), '')) end as lead_state,
             case when x.status in ('incall', 'dispo', 'dead') then nullif(btrim(x.lead ->> 'first_name'), '') end as lead_first,
             case when x.status in ('incall', 'dispo', 'dead') then nullif(btrim(x.lead ->> 'city'), '') end as lead_city,
             coalesce(nullif(upper(x.lead ->> 'campaign'), ''), nullif(x.campaign, '')) as campaign
      from seats x
      join lateral (
        select lg.user_id from public.dialer_agent_logins lg
        where lower(lg.dialer_user) = x.dialer_user order by lg.active desc, lg.updated_at desc limit 1
      ) lg on true
      left join lateral (
        select ag.display_name from public.agents ag
        where ag.user_id = lg.user_id order by (ag.canonical_agent_id is null) desc, ag.created_at limit 1
      ) a on true
      where lg.user_id <> uid
        and (owner or exists (select 1 from public.agents a2 where a2.user_id = lg.user_id and a2.id = any(mine)))
    )
    select jsonb_agg(jsonb_build_object(
             'dialer_user', s.dialer_user, 'name', s.name, 'status', s.status, 'call_started_at', s.call_started_at,
             'lead_state', s.lead_state, 'lead_first', s.lead_first, 'lead_city', s.lead_city, 'campaign', s.campaign,
             'state', coalesce(s.lead_state, case when s.campaign ~ '^GX[A-Z]{2}' then substr(s.campaign, 3, 2) end))
           order by case s.status when 'incall' then 0 when 'dispo' then 1 when 'ready' then 2 else 3 end,
                    s.call_started_at nulls last, s.name)
    from shaped s
  ), '[]'::jsonb));
end $$;
revoke all on function public.galaxy_dialer_live_floor() from public, anon;
grant execute on function public.galaxy_dialer_live_floor() to authenticated;
