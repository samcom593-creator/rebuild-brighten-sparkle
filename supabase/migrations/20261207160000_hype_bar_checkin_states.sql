-- MP-HYPE (Sam, 2026-12-07): a slim top hype bar for the signed-in site, a
-- morning goal check-in for producers, and a ledger for licensed-state replies.
--
-- Rules carried from earlier owner decisions:
--   * The team bar adds the standing $10,000 team award once, to BOTH the
--     progress and the goal, exactly like galaxy_recognition_total. The
--     adjustment is never named in copy; only adjusted numbers leave the server.
--   * The bar reads one cached row refreshed by pg_cron each minute, so every
--     open tab costs a primary-key read, never a production scan.
--   * Names only, no per-person dollars, in anything every teammate sees.

insert into public.system_settings(key, value)
values ('hype_bar_goal_daily', '30000')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- snapshot
create table if not exists galaxy_operations.hype_snapshot (
  id smallint primary key default 1 check (id = 1),
  day date not null,
  posted_ap numeric not null default 0,
  deals integer not null default 0,
  events jsonb not null default '[]'::jsonb,
  refreshed_at timestamptz not null default now()
);
alter table galaxy_operations.hype_snapshot enable row level security;
revoke all on galaxy_operations.hype_snapshot from public, anon, authenticated;

create or replace function galaxy_operations.refresh_hype_snapshot()
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  d date := (now() at time zone 'America/Phoenix')::date;
  t record;
  ev jsonb;
begin
  select * into t from galaxy_operations.team_policy_totals(d, d + 1);
  with deal_rows as (
    select a.display_name as name, count(*)::int as n, max(dl.posted_at) as at
      from public.deals dl join public.agents a on a.id = dl.agent_id
     where (dl.posted_at at time zone 'America/Phoenix')::date = d
       and dl.source = 'apex_native' and dl.duplicate_of_deal_id is null
       and dl.status::text in ('submitted','approved','issued','active','in_force','needs_review','pending')
       and nullif(btrim(a.display_name), '') is not null
       and not public.is_placeholder_agent(a.agent_code, a.user_id)
     group by a.display_name
  ), hire_rows as (
    select m.display_name as name, count(*)::int as n, max(h.hired_at) as at
      from galaxy_operations.verified_agent_hire_dates h
      join public.agents a on a.id = h.agent_id
      join public.agents m on m.id = a.manager_id
     where h.hire_day = d and nullif(btrim(m.display_name), '') is not null
     group by m.display_name
  ), lead_row as (
    -- Power-up: whoever holds #1 for the day by credited native deals (names only).
    select name, n, at from deal_rows where n >= 2 order by n desc, at asc limit 1
  ), all_rows as (
    select 'deal' as k, name, n, at from deal_rows
    union all
    select 'hire', name, n, at from hire_rows
    union all
    select 'lead', name, n, at + interval '1 second' from lead_row
  )
  select coalesce(jsonb_agg(jsonb_build_object('k', k, 'name', name, 'n', n, 'at', at) order by at desc), '[]'::jsonb)
    into ev
    from (select * from all_rows order by at desc nulls last limit 12) r;

  insert into galaxy_operations.hype_snapshot as s (id, day, posted_ap, deals, events, refreshed_at)
  values (1, d, coalesce(t.posted_ap, 0), coalesce(t.team_deals, 0)::int, ev, now())
  on conflict (id) do update
    set day = excluded.day, posted_ap = excluded.posted_ap, deals = excluded.deals,
        events = excluded.events, refreshed_at = excluded.refreshed_at;
end $$;
revoke all on function galaxy_operations.refresh_hype_snapshot() from public, anon, authenticated;

-- ------------------------------------------------------- morning check-in
create table if not exists public.galaxy_daily_checkins (
  user_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  day date not null,
  ap_goal integer not null check (ap_goal between 0 and 1000000),
  referral_goal integer not null check (referral_goal between 0 and 1000),
  hire_goal integer not null check (hire_goal between 0 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.galaxy_daily_checkins enable row level security;
drop policy if exists galaxy_daily_checkins_read on public.galaxy_daily_checkins;
create policy galaxy_daily_checkins_read on public.galaxy_daily_checkins
  for select to authenticated using (user_id = auth.uid() or public.apex_is_admin());
revoke insert, update, delete on public.galaxy_daily_checkins from anon, authenticated;

-- ---------------------------------------------------- licensed-state ledger
create table if not exists public.agent_state_replies (
  id bigserial primary key,
  agent_id uuid not null references public.agents(id) on delete cascade,
  channel text not null check (channel in ('email', 'slack', 'site')),
  message_ref text not null,
  states text[] not null,
  raw_excerpt text,
  received_at timestamptz not null default now(),
  unique (channel, message_ref)
);
alter table public.agent_state_replies enable row level security;
drop policy if exists agent_state_replies_admin_read on public.agent_state_replies;
create policy agent_state_replies_admin_read on public.agent_state_replies
  for select to authenticated using (public.apex_is_admin());
revoke insert, update, delete on public.agent_state_replies from anon, authenticated;

-- Merge reported states into agents.license_states (the first source the
-- hourly morning-leads refill reads) and record the reply once.
create or replace function galaxy_operations.apply_license_states(
  p_agent_id uuid, p_states text[], p_channel text, p_ref text, p_excerpt text
) returns text[]
language plpgsql
security definer
set search_path to ''
as $$
declare clean text[]; merged text[];
begin
  select array_agg(distinct upper(btrim(x)) order by upper(btrim(x))) into clean
    from unnest(coalesce(p_states, '{}'::text[])) x
   where upper(btrim(x)) in (select z.state from public.us_state_timezones z);
  if clean is null then return null; end if;
  insert into public.agent_state_replies (agent_id, channel, message_ref, states, raw_excerpt)
  values (p_agent_id, p_channel, p_ref, clean, left(p_excerpt, 500))
  on conflict (channel, message_ref) do nothing;
  update public.agents a
     set license_states = (select array_agg(distinct s order by s)
                             from unnest(coalesce(a.license_states, '{}'::text[]) || clean) s)
   where a.id = p_agent_id
  returning a.license_states into merged;
  return merged;
end $$;
revoke all on function galaxy_operations.apply_license_states(uuid, text[], text, text, text) from public, anon, authenticated;

-- ------------------------------------------------------------- RPCs
create or replace function public.galaxy_hype_bar()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  s record;
  today date := (now() at time zone 'America/Phoenix')::date;
  goal numeric;
  mine jsonb;
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then return null; end if;
  select * into s from galaxy_operations.hype_snapshot where id = 1;
  select coalesce(nullif(btrim(value), '')::numeric, 30000) into goal
    from public.system_settings where key = 'hype_bar_goal_daily';
  select jsonb_build_object('ap', c.ap_goal, 'referrals', c.referral_goal, 'hires', c.hire_goal) into mine
    from public.galaxy_daily_checkins c where c.user_id = auth.uid() and c.day = today;
  return jsonb_build_object(
    'progress', round(case when s.day = today then s.posted_ap else 0 end) + 10000,
    'goal', coalesce(goal, 30000) + 10000,
    'deals', case when s.day = today then s.deals else 0 end,
    'events', case when s.day = today then s.events else '[]'::jsonb end,
    'mine', mine);
end $$;
revoke all on function public.galaxy_hype_bar() from public, anon;
grant execute on function public.galaxy_hype_bar() to authenticated;

-- Who is asked: an active agent login that has at least one credited sale.
create or replace function galaxy_operations.checkin_agent(p_user uuid)
returns table (agent_id uuid, first_name text, has_states boolean)
language sql
stable
security definer
set search_path to ''
as $$
  select a.id, split_part(btrim(a.display_name), ' ', 1),
         coalesce(array_length(a.license_states, 1), 0) > 0
    from public.agents a
   where a.user_id = p_user and coalesce(a.account_mode, 'agent') = 'agent'
     and a.status::text = 'active' and not coalesce(a.is_deactivated, false)
     and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
     and exists (select 1 from public.v_production_canonical p
                  where p.agent_id = a.id and p.annual_premium > 0)
   order by a.created_at
   limit 1
$$;
revoke all on function galaxy_operations.checkin_agent(uuid) from public, anon, authenticated;

create or replace function public.galaxy_checkin_today()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare ag record; c record; today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then
    return jsonb_build_object('eligible', false);
  end if;
  select * into ag from galaxy_operations.checkin_agent(auth.uid());
  if ag.agent_id is null then return jsonb_build_object('eligible', false); end if;
  select * into c from public.galaxy_daily_checkins where user_id = auth.uid() and day = today;
  return jsonb_build_object('eligible', true, 'done', c.user_id is not null, 'day', today,
    'first_name', ag.first_name, 'needs_states', not ag.has_states);
end $$;
revoke all on function public.galaxy_checkin_today() from public, anon;
grant execute on function public.galaxy_checkin_today() to authenticated;

create or replace function public.galaxy_submit_checkin(
  p_ap integer, p_referrals integer, p_hires integer, p_states text[] default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare ag record; today date := (now() at time zone 'America/Phoenix')::date; merged text[];
begin
  if auth.uid() is null or public.galaxy_workspace_admitted() is not true then
    raise exception 'Access denied' using errcode = '42501';
  end if;
  select * into ag from galaxy_operations.checkin_agent(auth.uid());
  if ag.agent_id is null then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_ap is null or p_ap < 0 or p_ap > 1000000 or p_referrals is null or p_referrals < 0 or p_referrals > 1000
     or p_hires is null or p_hires < 0 or p_hires > 1000 then
    raise exception 'Invalid goals' using errcode = '22023';
  end if;
  insert into public.galaxy_daily_checkins (user_id, agent_id, day, ap_goal, referral_goal, hire_goal)
  values (auth.uid(), ag.agent_id, today, p_ap, p_referrals, p_hires)
  on conflict (user_id, day) do update
    set ap_goal = excluded.ap_goal, referral_goal = excluded.referral_goal,
        hire_goal = excluded.hire_goal, updated_at = now();
  if coalesce(array_length(p_states, 1), 0) > 0 then
    merged := galaxy_operations.apply_license_states(ag.agent_id, p_states, 'site',
      'checkin:' || auth.uid() || ':' || today, array_to_string(p_states, ','));
  end if;
  return jsonb_build_object('ok', true, 'states', merged);
end $$;
revoke all on function public.galaxy_submit_checkin(integer, integer, integer, text[]) from public, anon;
grant execute on function public.galaxy_submit_checkin(integer, integer, integer, text[]) to authenticated;

-- Owner-only roll-up of today's check-ins (Sam's morning read).
create or replace function public.galaxy_checkins_admin(p_day date default null)
returns table (name text, ap_goal integer, referral_goal integer, hire_goal integer, at timestamptz)
language sql
stable
security definer
set search_path to ''
as $$
  select a.display_name, c.ap_goal, c.referral_goal, c.hire_goal, c.updated_at
    from public.galaxy_daily_checkins c left join public.agents a on a.id = c.agent_id
   where public.apex_is_admin()
     and c.day = coalesce(p_day, (now() at time zone 'America/Phoenix')::date)
   order by c.ap_goal desc, a.display_name
$$;
revoke all on function public.galaxy_checkins_admin(date) from public, anon;
grant execute on function public.galaxy_checkins_admin(date) to authenticated;

select galaxy_operations.refresh_hype_snapshot();
select cron.schedule('galaxy-hype-snapshot', '* * * * *', $job$select galaxy_operations.refresh_hype_snapshot()$job$);
