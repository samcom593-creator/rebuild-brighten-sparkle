-- MP-311 Galaxy call screen (owner, 2026-12-09: the vendor's agent page "looks too technical ... a lot of clutter",
-- the screen agents work in "should be miles ... better than either" of the vendor's two views).
-- The dialer's agent page keeps running out of sight; the portal draws its own screen from what that page reports.
--   dialer_agent_state : one row per dialer login = what that agent is doing right now (and who is on the line).
--   dialer_call_log    : one row per finished call, written when the agent saves the outcome.
-- Writes come only from the dialer-hook edge function (service role). An agent reads their OWN state row, nothing else.

create table if not exists public.dialer_agent_state (
  dialer_user text primary key,
  status text not null default 'offline' check (status in ('offline', 'paused', 'ready', 'incall', 'dead', 'dispo', 'saved', 'problem')),
  status_at timestamptz not null default now(),
  event text,
  event_counter integer,
  lead_id text,
  lead jsonb,
  call_started_at timestamptz,
  -- While an outcome is still owed, the dialer may already say what comes next (ready or paused). Kept here until the outcome is saved.
  wrap_next text check (wrap_next in ('ready', 'paused')),
  alert text,
  alert_at timestamptz,
  session_started_at timestamptz,
  updated_at timestamptz not null default now()
);
comment on table public.dialer_agent_state is 'MP-311 Galaxy call screen: what each dialer login is doing right now. Written by the dialer-hook function; an agent reads only their own row.';

create table if not exists public.dialer_call_log (
  id bigint generated always as identity primary key,
  dialer_user text not null,
  campaign text,
  list_id text,
  lead_id text,
  vendor_lead_code text,
  phone text,
  first_name text,
  last_name text,
  state text,
  status text,
  talk_seconds integer,
  call_id text,
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists dialer_call_log_user_time on public.dialer_call_log (dialer_user, created_at desc);
comment on table public.dialer_call_log is 'MP-311 Galaxy Dialer: one row per finished call (outcome saved by the agent). Service role only until the manager view ships.';

alter table public.dialer_agent_state enable row level security;
alter table public.dialer_call_log enable row level security;
revoke all on table public.dialer_agent_state from public, anon, authenticated;
revoke all on table public.dialer_call_log from public, anon, authenticated;

-- The caller's own dialer login, or null. dialer_agent_logins has no policies, so the row rule below asks through this.
create or replace function public.galaxy_my_dialer_user()
 returns text
 language sql
 stable security definer
 set search_path to ''
as $function$
  select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active
$function$;
revoke all on function public.galaxy_my_dialer_user() from public, anon;
grant execute on function public.galaxy_my_dialer_user() to authenticated;

grant select on table public.dialer_agent_state to authenticated;
drop policy if exists dialer_agent_state_own on public.dialer_agent_state;
create policy dialer_agent_state_own on public.dialer_agent_state
  for select to authenticated
  using (dialer_user = (select public.galaxy_my_dialer_user()));

-- What the portal's call screen reads: the caller's own row (or null), without the dialer's bookkeeping columns.
create or replace function public.galaxy_my_dialer_state()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select to_jsonb(s) - 'event' - 'event_counter' - 'wrap_next'
  from public.dialer_agent_state s
  where s.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active)
$function$;
revoke all on function public.galaxy_my_dialer_state() from public, anon;
grant execute on function public.galaxy_my_dialer_state() to authenticated;

-- One event from the agent page. Unknown logins and unknown events change nothing.
-- These arrive from the agent's own browser, so they are treated as hints about that one agent's screen: they can move
-- the status of that login and nothing else. Lead details only ever come from galaxy_dialer_call_start (dialer server).
create or replace function public.galaxy_dialer_event(p_user text, p_event text, p_message text, p_lead_id text, p_counter integer)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  cur public.dialer_agent_state%rowtype;
  next_status text;
  msg text := nullif(left(coalesce(p_message, ''), 300), '');
  v_lead text := nullif(left(coalesce(p_lead_id, ''), 20), '');
begin
  if p_user is null or p_event is null then return 'ignored'; end if;
  if not exists (select 1 from public.dialer_agent_logins l where l.dialer_user = p_user and l.active) then return 'unknown_user'; end if;
  if p_event not in ('logged_in', 'state_ready', 'state_paused', 'call_answered', 'call_dead', 'customer_gone', 'agent_hangup',
                     'dispo_screen_open', 'dispo_set', 'logged_out', 'logged_out_complete', 'none_in_session',
                     'session_disabled', 'login_invalid', 'agent_alert') then
    return 'ignored';
  end if;

  insert into public.dialer_agent_state (dialer_user) values (p_user) on conflict (dialer_user) do nothing;
  select s.* into cur from public.dialer_agent_state s where s.dialer_user = p_user for update;

  -- A late copy of an older event must not undo a newer one. A new session starts its count again at logged_in.
  if p_event <> 'logged_in' and p_counter is not null and cur.event_counter is not null
     and p_counter < cur.event_counter and p_counter >= 3 and cur.updated_at > now() - interval '30 minutes' then
    return 'stale';
  end if;

  if p_event = 'agent_alert' then
    update public.dialer_agent_state set alert = msg, alert_at = now(), updated_at = now() where dialer_user = p_user;
    return 'alert';
  end if;
  if p_event = 'none_in_session' then
    update public.dialer_agent_state set alert = 'phone_not_connected', alert_at = now(), event = p_event,
           event_counter = coalesce(p_counter, event_counter), updated_at = now() where dialer_user = p_user;
    return 'alert';
  end if;

  next_status := case
    when p_event = 'logged_in' then 'paused'
    when p_event in ('logged_out', 'logged_out_complete') then 'offline'
    when p_event in ('session_disabled', 'login_invalid') then 'problem'
    when p_event = 'call_answered' then 'incall'
    when p_event in ('call_dead', 'customer_gone') then case when cur.status = 'incall' then 'dead' else cur.status end
    when p_event in ('agent_hangup', 'dispo_screen_open') then case when cur.status in ('incall', 'dead', 'dispo') then 'dispo' else cur.status end
    -- Outcome saved: go where the dialer already said it was going, or wait for it to say.
    when p_event = 'dispo_set' then case when cur.status in ('incall', 'dead', 'dispo') then coalesce(cur.wrap_next, 'saved') else cur.status end
    -- Ready and Paused describe the time between calls. While a call or its outcome is open they are remembered, not shown.
    when p_event = 'state_ready' then case when cur.status in ('incall', 'dead', 'dispo') then cur.status else 'ready' end
    when p_event = 'state_paused' then case when cur.status in ('incall', 'dead', 'dispo') then cur.status else 'paused' end
    else cur.status
  end;

  update public.dialer_agent_state s set
    status = next_status,
    status_at = case when next_status is distinct from cur.status then now() else s.status_at end,
    event = p_event,
    event_counter = case when p_event = 'logged_in' then coalesce(p_counter, 0) else coalesce(p_counter, s.event_counter) end,
    session_started_at = case when p_event = 'logged_in' then now() else s.session_started_at end,
    wrap_next = case when next_status not in ('incall', 'dead', 'dispo') or p_event = 'call_answered' then null
                     when p_event = 'state_ready' then 'ready'
                     when p_event = 'state_paused' then 'paused'
                     else s.wrap_next end,
    lead_id = case when p_event = 'call_answered' then coalesce(v_lead, s.lead_id)
                   when next_status in ('ready', 'paused', 'offline', 'problem') then null else s.lead_id end,
    lead = case when p_event = 'call_answered' and v_lead is not null and s.lead ->> 'lead_id' is distinct from v_lead then null
                when next_status in ('ready', 'paused', 'offline', 'problem') then null else s.lead end,
    call_started_at = case when p_event = 'call_answered' and cur.status <> 'incall' then now()
                           when next_status in ('ready', 'paused', 'offline', 'problem') then null else s.call_started_at end,
    alert = case when p_event in ('session_disabled', 'login_invalid') then p_event
                 when p_event in ('logged_in', 'call_answered', 'state_ready') then null else s.alert end,
    alert_at = case when p_event in ('session_disabled', 'login_invalid') then now()
                    when p_event in ('logged_in', 'call_answered', 'state_ready') then null else s.alert_at end,
    updated_at = now()
  where s.dialer_user = p_user;
  return next_status;
end $function$;

-- The dialer server says a call was handed to an agent, with the lead it dialed. Trusted (server to server, keyed).
create or replace function public.galaxy_dialer_call_start(p_user text, p_lead jsonb)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_lead text := nullif(left(coalesce(p_lead ->> 'lead_id', ''), 20), '');
begin
  if p_user is null or v_lead is null then return 'ignored'; end if;
  if not exists (select 1 from public.dialer_agent_logins l where l.dialer_user = p_user and l.active) then return 'unknown_user'; end if;
  insert into public.dialer_agent_state (dialer_user) values (p_user) on conflict (dialer_user) do nothing;
  update public.dialer_agent_state s set
    lead = p_lead,
    lead_id = v_lead,
    -- A late copy for a call that already ended only fills in who it was; it does not put the agent back on the line.
    status = case when s.status in ('dead', 'dispo') and s.lead_id = v_lead then s.status else 'incall' end,
    status_at = case when s.status in ('incall', 'dead', 'dispo') and s.lead_id is not distinct from v_lead then s.status_at else now() end,
    call_started_at = case when s.status in ('incall', 'dead', 'dispo') and s.call_started_at is not null and s.lead_id is not distinct from v_lead
                           then s.call_started_at else now() end,
    wrap_next = case when s.status in ('dead', 'dispo') and s.lead_id = v_lead then s.wrap_next else null end,
    alert = null, alert_at = null,
    updated_at = now()
  where s.dialer_user = p_user;
  return 'incall';
end $function$;

-- The dialer server says the agent saved an outcome. One log row per call.
create or replace function public.galaxy_dialer_call_done(p_user text, p_call jsonb)
 returns bigint
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  new_id bigint;
  secs integer := case when (p_call ->> 'talk_seconds') ~ '^[0-9]{1,6}$' then (p_call ->> 'talk_seconds')::integer else null end;
begin
  if p_user is null or p_call is null then return null; end if;
  if not exists (select 1 from public.dialer_agent_logins l where l.dialer_user = p_user) then return null; end if;
  insert into public.dialer_call_log (dialer_user, campaign, list_id, lead_id, vendor_lead_code, phone, first_name, last_name, state, status, talk_seconds, call_id, raw)
  values (p_user, left(p_call ->> 'campaign', 20), left(p_call ->> 'list_id', 20), left(p_call ->> 'lead_id', 20), left(p_call ->> 'vendor_lead_code', 60),
          left(p_call ->> 'phone', 20), left(p_call ->> 'first_name', 60), left(p_call ->> 'last_name', 60), left(p_call ->> 'state', 4),
          left(p_call ->> 'status', 12), secs, left(p_call ->> 'call_id', 60), p_call)
  returning id into new_id;
  -- Backstop: the outcome is saved for sure, so the screen leaves the call even if the agent page's own event was lost.
  update public.dialer_agent_state s set
    status = coalesce(s.wrap_next, 'saved'), status_at = now(), wrap_next = null, updated_at = now()
  where s.dialer_user = p_user and s.status in ('incall', 'dead', 'dispo')
    and s.lead_id is not distinct from nullif(left(p_call ->> 'lead_id', 20), '');
  return new_id;
end $function$;

revoke all on function public.galaxy_dialer_event(text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.galaxy_dialer_call_start(text, jsonb) from public, anon, authenticated;
revoke all on function public.galaxy_dialer_call_done(text, jsonb) from public, anon, authenticated;
grant execute on function public.galaxy_dialer_event(text, text, text, text, integer) to service_role;
grant execute on function public.galaxy_dialer_call_start(text, jsonb) to service_role;
grant execute on function public.galaxy_dialer_call_done(text, jsonb) to service_role;

-- The portal listens for its own row changing.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dialer_agent_state') then
    alter publication supabase_realtime add table public.dialer_agent_state;
  end if;
end $$;
