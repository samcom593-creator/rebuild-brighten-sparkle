-- Galaxy Dialer in Lead Manager (Sam 2026-12-10: "make sure the galaxy dialer is in lead manager so i can turn off inactivity").
-- 1. Inactive on the Dialer and lead switches page now closes the person's Galaxy Dialer seat too; Back on reopens it.
-- 2. People with only a Galaxy seat get their own Inactive / Back on (galaxy_seat_inactive) and a row on that page (galaxy_seat_board).
-- Never while they are on a Galaxy call: a seat closed mid-call drops the customer, so Inactive refuses and says so.
-- A seat closed this way carries off_reason 'inactive' ('inactive+leads' when this press also hid their leads).

create or replace function galaxy_operations.galaxy_seat_on_call(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.dialer_agent_logins l join public.dialer_agent_state s on s.dialer_user = l.dialer_user
     where l.user_id = p_user and s.status in ('incall', 'dead', 'dispo') and s.status_at > now() - interval '45 minutes')
$$;
revoke all on function galaxy_operations.galaxy_seat_on_call(uuid) from public, anon, authenticated;

create or replace function public.dialer_access_inactive(p_uid integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- Sam 2026-12-10: the Galaxy Dialer seat closes with it. Never mid-call: a seat closed on a live call drops the customer.
  if v_user is not null and galaxy_operations.galaxy_seat_on_call(v_user) then
    raise exception '% is on a Galaxy Dialer call right now. Press Inactive again when the call ends.', v_person using errcode = '55P03';
  end if;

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

  if v_user is not null then
    update public.dialer_agent_logins l set active = false, off_reason = 'inactive', updated_at = now()
     where l.user_id = v_user and l.owner_switch and l.active;
    if found then
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (v_user, 'off', 'owner: inactive');
    end if;
  end if;

  update galaxy_operations.dialer_inactive_calls set ended_at = now() where rm_user_id = p_uid and ended_at is null;
  insert into galaxy_operations.dialer_inactive_calls (rm_user_id, user_id, person, called_by, paused_leads)
  values (p_uid, v_user, v_person, auth.uid(), v_paused)
  returning id into v_id;
  return jsonb_build_object('uid', p_uid, 'call', v_id, 'person', v_person, 'leads_hidden', v_paused);
end $function$;

create or replace function public.dialer_access_active(p_uid integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if c.user_id is not null then
    update public.dialer_agent_logins l set active = true, off_reason = null, rules_reset_at = now(), updated_at = now()
     where l.user_id = c.user_id and l.owner_switch and not l.active and l.off_reason like 'inactive%';
    if found then
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (c.user_id, 'on', 'owner: back on');
    end if;
  end if;
  update galaxy_operations.dialer_access
     set allowed = true, off_with_leads = false, note = null, changed_at = now(), changed_by = auth.uid(),
         signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null
   where rm_user_id = p_uid and not is_system;
  return jsonb_build_object('uid', p_uid, 'allowed', true, 'leads_back', c.paused_leads);
end $function$;

-- Every Galaxy Dialer seat, for the owner's Dialer and lead switches page.
create or replace function public.galaxy_seat_board()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  return coalesce((
    with held as (
      select g.user_id, count(i.id)::int as live_leads
        from public.lead_bundle_grants g
        join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
        join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
       where g.revoked_at is null group by g.user_id)
    select jsonb_agg(jsonb_build_object(
             'user_id', l.user_id, 'login', l.dialer_user,
             'name', coalesce((select nullif(btrim(a.display_name), '') from public.agents a where a.user_id = l.user_id
                                order by (a.canonical_agent_id is null) desc, a.created_at limit 1), l.dialer_user),
             'on', l.active, 'can_switch', l.owner_switch,
             'inactive', coalesce(l.off_reason like 'inactive%', false),
             'states', coalesce(cardinality(l.states_by_owner),
                                (select count(distinct substr(c, 3, 2))::int from unnest(l.campaigns) c where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST')),
             'on_call', galaxy_operations.galaxy_seat_on_call(l.user_id),
             'leads_paused', galaxy_operations.lead_view_paused(l.user_id),
             'live_leads', coalesce(h.live_leads, 0))
           order by l.active desc, lower(l.dialer_user))
      from public.dialer_agent_logins l left join held h on h.user_id = l.user_id), '[]'::jsonb);
end $$;
revoke all on function public.galaxy_seat_board() from public, anon;
grant execute on function public.galaxy_seat_board() to authenticated;

-- Inactive / Back on for a Galaxy seat (people with no ReadyMode login use this; ReadyMode rows go through dialer_access_inactive).
create or replace function public.galaxy_seat_inactive(p_user_id uuid, p_inactive boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  l public.dialer_agent_logins%rowtype;
  v_paused boolean := false;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  select * into l from public.dialer_agent_logins where user_id = p_user_id for update;
  if not found then raise exception 'No Galaxy Dialer seat for that person.' using errcode = '22023'; end if;
  if not l.owner_switch then raise exception 'That seat is always on.' using errcode = '22023'; end if;
  if coalesce(p_inactive, true) then
    if coalesce(l.off_reason like 'inactive%', false) and not l.active then return jsonb_build_object('user_id', p_user_id, 'inactive', true, 'again', true); end if;
    if galaxy_operations.galaxy_seat_on_call(p_user_id) then
      raise exception 'They are on a Galaxy Dialer call right now. Press Inactive again when the call ends.' using errcode = '55P03';
    end if;
    if p_user_id is distinct from auth.uid() and not galaxy_operations.lead_view_paused(p_user_id) then
      perform public.lead_view_pause_set(p_user_id, true);
      v_paused := true;
    end if;
    update public.dialer_agent_logins set active = false, off_reason = case when v_paused then 'inactive+leads' else 'inactive' end, updated_at = now()
     where user_id = p_user_id;
    insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'off', 'owner: inactive');
    return jsonb_build_object('user_id', p_user_id, 'inactive', true, 'leads_hidden', v_paused);
  end if;
  if not coalesce(l.off_reason like 'inactive%', false) then raise exception 'That seat is not off for inactivity.' using errcode = '22023'; end if;
  if l.off_reason = 'inactive+leads' and galaxy_operations.lead_view_paused(p_user_id) then perform public.lead_view_pause_set(p_user_id, false); end if;
  update public.dialer_agent_logins set active = true, off_reason = null, rules_reset_at = now(), updated_at = now() where user_id = p_user_id;
  insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'on', 'owner: back on');
  return jsonb_build_object('user_id', p_user_id, 'inactive', false, 'leads_back', l.off_reason = 'inactive+leads');
end $$;
revoke all on function public.galaxy_seat_inactive(uuid, boolean) from public, anon;
grant execute on function public.galaxy_seat_inactive(uuid, boolean) to authenticated;
