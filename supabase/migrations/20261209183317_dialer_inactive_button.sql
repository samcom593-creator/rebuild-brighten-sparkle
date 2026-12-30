-- Dialer switch page: one tap for "this person is inactive" (Sam, 2026-12-09).
-- "I can tap a button for inactivity to close their dialer and their leads temporarily ... and the message says
--  First Last's dialer has been turned off for inactivity. Hop on to claim their seat."
--
-- One press:
--   * hides the person's leads (lead_view_pause_set: nothing is taken away), which already switches off every dialer
--     login linked to them (trg_dialer_follows_leads),
--   * switches off the pressed login itself, and
--   * records the press in galaxy_operations.dialer_inactive_calls.
-- A job on the office Mac (readymode-bot/scripts/rm-inactive-announce.mjs, run by the dialer switch job every minute)
-- posts the line to Slack #general and Discord #general once ReadyMode really has the login off, so the seat is free
-- when the team reads it. "Back on" undoes the press: the leads it hid come back and the dialer login is on again.
-- Nothing existing is redefined. Additive. Safe to run more than once.

create table if not exists galaxy_operations.dialer_inactive_calls (
  id bigint generated always as identity primary key,
  rm_user_id integer not null,
  user_id uuid,
  person text not null,
  called_at timestamptz not null default now(),
  called_by uuid,
  paused_leads boolean not null default false,
  ended_at timestamptz,
  slack_at timestamptz,
  slack_detail text,
  discord_at timestamptz,
  discord_detail text
);
comment on table galaxy_operations.dialer_inactive_calls is 'One row per press of Inactive on the dialer switch page. slack_at / discord_at are set by the office Mac when the line is really in the channel.';
comment on column galaxy_operations.dialer_inactive_calls.paused_leads is 'This press hid the person''s leads, so Back on shows them again. False when their leads were already hidden or the login has no Galaxy account.';
create index if not exists dialer_inactive_calls_open on galaxy_operations.dialer_inactive_calls (rm_user_id) where ended_at is null;
alter table galaxy_operations.dialer_inactive_calls enable row level security;
revoke all on galaxy_operations.dialer_inactive_calls from public, anon, authenticated;

create or replace function public.dialer_access_inactive(p_uid integer)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  d galaxy_operations.dialer_access%rowtype;
  v_user uuid;
  v_person text;
  v_paused boolean := false;
  v_id bigint;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  select * into d from galaxy_operations.dialer_access where rm_user_id = p_uid and not is_system for update;
  if not found then raise exception 'No dialer login %.', p_uid using errcode = '22023'; end if;
  if d.rm_group_id = '46' then raise exception 'That is an admin login. Use its dialer switch.' using errcode = '22023'; end if;

  -- pressed twice: one press, one message
  if not d.allowed and d.note = 'Off for inactivity' then
    select c.id into v_id from galaxy_operations.dialer_inactive_calls c
     where c.rm_user_id = p_uid and c.ended_at is null order by c.id desc limit 1;
    if v_id is not null then return jsonb_build_object('uid', p_uid, 'call', v_id, 'again', true); end if;
  end if;

  -- the same person the switch page shows on this row; the login's own record is the fallback
  select w.user_id, w.display_name into v_user, v_person
    from (
      select a.user_id, a.display_name, 1 as pri
        from public.readymode_agent_aliases al join public.agents a on a.id = al.agent_id
       where al.agent_raw = lower(btrim(d.rm_name)) and al.person_type = 'agent'
      union all
      select a.user_id, a.display_name, 2
        from galaxy_operations.readymode_personal_logins pl join public.agents a on a.id = pl.agent_id
       where pl.rm_user_id = p_uid
    ) w order by w.pri limit 1;
  v_person := coalesce(nullif(btrim(v_person), ''), nullif(btrim(d.rm_name), ''), 'An agent');

  if v_user is not null and v_user is distinct from auth.uid() and not galaxy_operations.lead_view_paused(v_user) then
    perform public.lead_view_pause_set(v_user, true);
    v_paused := true;
  end if;

  -- the pressed login, and every login the pause just switched off for this person, say why they are off
  update galaxy_operations.dialer_access x
     set allowed = false, note = 'Off for inactivity', changed_at = now(), changed_by = auth.uid(),
         off_with_leads = (x.off_with_leads or (x.rm_user_id = p_uid and v_paused)),
         signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null
   where not x.is_system
     and (x.rm_user_id = p_uid
          or (v_paused and x.off_with_leads and x.note = 'Off with leads' and lower(btrim(x.rm_name)) in (
                select al.agent_raw from public.readymode_agent_aliases al
                  join public.agents a on a.id = al.agent_id
                 where al.person_type = 'agent' and a.user_id = v_user)));

  update galaxy_operations.dialer_inactive_calls set ended_at = now() where rm_user_id = p_uid and ended_at is null;
  insert into galaxy_operations.dialer_inactive_calls (rm_user_id, user_id, person, called_by, paused_leads)
  values (p_uid, v_user, v_person, auth.uid(), v_paused)
  returning id into v_id;
  return jsonb_build_object('uid', p_uid, 'call', v_id, 'person', v_person, 'leads_hidden', v_paused);
end $$;
revoke all on function public.dialer_access_inactive(integer) from public, anon;
grant execute on function public.dialer_access_inactive(integer) to authenticated, service_role;

-- "Back on": undo one press. Leads come back only if that press hid them.
create or replace function public.dialer_access_active(p_uid integer)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare c galaxy_operations.dialer_inactive_calls%rowtype;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  select * into c from galaxy_operations.dialer_inactive_calls
   where rm_user_id = p_uid and ended_at is null order by id desc limit 1 for update;
  if not found then raise exception 'That login is not off for inactivity.' using errcode = '22023'; end if;
  update galaxy_operations.dialer_inactive_calls set ended_at = now() where rm_user_id = p_uid and ended_at is null;
  if c.paused_leads and c.user_id is not null and galaxy_operations.lead_view_paused(c.user_id) then
    perform public.lead_view_pause_set(c.user_id, false);
  end if;
  update galaxy_operations.dialer_access
     set allowed = true, off_with_leads = false, note = null, changed_at = now(), changed_by = auth.uid(),
         signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null
   where rm_user_id = p_uid and not is_system;
  return jsonb_build_object('uid', p_uid, 'allowed', true, 'leads_back', c.paused_leads);
end $$;
revoke all on function public.dialer_access_active(integer) from public, anon;
grant execute on function public.dialer_access_active(integer) to authenticated, service_role;

-- Which logins are off for inactivity right now, and whether the team was told. A login switched back on by hand
-- (its note is cleared) drops out without anyone pressing Back on.
create or replace function public.dialer_inactive_board()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $$
declare v jsonb;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'uid', c.rm_user_id, 'since', c.called_at, 'leads_hidden', c.paused_leads,
           'slack', c.slack_at is not null, 'discord', c.discord_at is not null)), '[]'::jsonb) into v
    from galaxy_operations.dialer_inactive_calls c
    join galaxy_operations.dialer_access d on d.rm_user_id = c.rm_user_id
   where c.ended_at is null and not d.allowed and d.note = 'Off for inactivity'
     and c.id = (select max(c2.id) from galaxy_operations.dialer_inactive_calls c2
                  where c2.rm_user_id = c.rm_user_id and c2.ended_at is null);
  return v;
end $$;
revoke all on function public.dialer_inactive_board() from public, anon;
grant execute on function public.dialer_inactive_board() to authenticated, service_role;
