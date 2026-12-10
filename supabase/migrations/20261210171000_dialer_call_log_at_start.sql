-- Galaxy Dialer: every call is in the call log from the moment it connects, not only once an outcome is saved.
-- Sam, 2026-12-10: Jontay sold a deal, a site update reloaded his tab, the call dropped before an outcome, and the call
-- was nowhere: no history, no way to dial her back. Now:
--   galaxy_dialer_call_start  writes an open row (status null) for the call. A second start for the same lead within
--                             15 minutes is the same call (late copies happen) and writes nothing. Any other open row of
--                             this agent's is a call that ended with no outcome: it is closed as ERI ("call cut off").
--   galaxy_dialer_call_done   fills in that open row with the outcome; with no open row (older feed, lost start) it
--                             inserts, as before. One row per call either way, so call counts do not double.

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

  -- The call log row for this call, written now so a call that drops before its outcome is still on record.
  if not exists (
    select 1 from public.dialer_call_log c
    where c.dialer_user = p_user and c.lead_id = v_lead and c.created_at > now() - interval '15 minutes'
  ) then
    update public.dialer_call_log c set status = 'ERI', raw = c.raw || jsonb_build_object('closed', 'next call started with no outcome')
    where c.dialer_user = p_user and c.status is null and c.created_at > now() - interval '1 day';
    insert into public.dialer_call_log (dialer_user, campaign, list_id, lead_id, vendor_lead_code, phone, first_name, last_name, state, status, call_id, raw)
    values (p_user, left(p_lead ->> 'campaign', 20), left(p_lead ->> 'list_id', 20), v_lead, left(p_lead ->> 'vendor_lead_code', 60),
            left(p_lead ->> 'phone_number', 20), left(p_lead ->> 'first_name', 60), left(p_lead ->> 'last_name', 60), left(p_lead ->> 'state', 4),
            null, left(p_lead ->> 'call_id', 60), jsonb_build_object('open', true));
  end if;
  return 'incall';
end $function$;

create or replace function public.galaxy_dialer_call_done(p_user text, p_call jsonb)
 returns bigint
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  new_id bigint;
  v_lead text := nullif(left(p_call ->> 'lead_id', 20), '');
  secs integer := case when (p_call ->> 'talk_seconds') ~ '^[0-9]{1,6}$' then (p_call ->> 'talk_seconds')::integer else null end;
begin
  if p_user is null or p_call is null then return null; end if;
  if not exists (select 1 from public.dialer_agent_logins l where l.dialer_user = p_user) then return null; end if;
  -- The open row this call wrote when it connected (or one closed as cut off while its outcome was still on the way).
  select c.id into new_id from public.dialer_call_log c
  where c.dialer_user = p_user and c.lead_id = v_lead and c.created_at > now() - interval '3 hours'
    and (c.status is null or (c.status = 'ERI' and c.raw ? 'closed'))
  order by c.created_at desc limit 1;
  if new_id is not null then
    update public.dialer_call_log c set
      campaign = coalesce(left(p_call ->> 'campaign', 20), c.campaign),
      list_id = coalesce(left(p_call ->> 'list_id', 20), c.list_id),
      vendor_lead_code = coalesce(left(p_call ->> 'vendor_lead_code', 60), c.vendor_lead_code),
      phone = coalesce(left(p_call ->> 'phone', 20), c.phone),
      first_name = coalesce(left(p_call ->> 'first_name', 60), c.first_name),
      last_name = coalesce(left(p_call ->> 'last_name', 60), c.last_name),
      state = coalesce(left(p_call ->> 'state', 4), c.state),
      status = left(p_call ->> 'status', 12),
      talk_seconds = secs,
      call_id = coalesce(left(p_call ->> 'call_id', 60), c.call_id),
      raw = (c.raw - 'open' - 'closed') || p_call
    where c.id = new_id;
  else
    insert into public.dialer_call_log (dialer_user, campaign, list_id, lead_id, vendor_lead_code, phone, first_name, last_name, state, status, talk_seconds, call_id, raw)
    values (p_user, left(p_call ->> 'campaign', 20), left(p_call ->> 'list_id', 20), v_lead, left(p_call ->> 'vendor_lead_code', 60),
            left(p_call ->> 'phone', 20), left(p_call ->> 'first_name', 60), left(p_call ->> 'last_name', 60), left(p_call ->> 'state', 4),
            left(p_call ->> 'status', 12), secs, left(p_call ->> 'call_id', 60), p_call)
    returning id into new_id;
  end if;
  -- Backstop: the outcome is saved for sure, so the screen leaves the call even if the agent page's own event was lost.
  update public.dialer_agent_state s set
    status = coalesce(s.wrap_next, 'saved'), status_at = now(), wrap_next = null, updated_at = now()
  where s.dialer_user = p_user and s.status in ('incall', 'dead', 'dispo')
    and s.lead_id is not distinct from v_lead;
  return new_id;
end $function$;
