-- Galaxy call screen: signing in again must not show "problem".
--
-- The dialer's agent page sends session_disabled right after logged_in whenever the new sign-in replaced an older
-- session of the same login. That notice is about the OLD session. The first version of this function treated every
-- session_disabled as a problem with the current one, so anyone who reopened the Dialer tab without ending their
-- session first landed on the problem screen, and "Try again" repeated it.
--
-- Same function, one added rule. Grants and owner are unchanged by create or replace.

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

  -- "session_disabled" means two different things. With no reason attached, the page that has just signed in is
  -- saying it closed an OLDER session of the same login: the new session is fine (2026-12-09: the owner signed in
  -- again and was shown "problem" in the same second). With a reason (LIVE_AGENT, DEAD_EXTERNAL) a page is
  -- reporting that its own session was closed. In the seconds after a sign-in that is the older page, in another
  -- tab, reporting its own end, which also says nothing about the session that replaced it.
  if p_event = 'session_disabled'
     and (msg is null or (cur.session_started_at is not null and cur.session_started_at > now() - interval '20 seconds')) then
    return 'ignored';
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
