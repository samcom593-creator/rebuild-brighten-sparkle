-- Dialer follows leads (Sam 2026-12-08): "Lock down ReadyMode the same way."
--
-- When an agent's leads go off (owner switch on the access board, or the 7-day no-deal rule), every ReadyMode
-- login linked to them (readymode_agent_aliases, the same link the board shows) is switched off too. The
-- readymode-access bot carries the switch out within a minute. Turning their leads back on turns back on only the
-- logins this rule turned off. Flipping a dialer switch by hand clears the mark, so a manual choice always wins.

alter table galaxy_operations.dialer_access add column if not exists off_with_leads boolean not null default false;

create or replace function galaxy_operations.dialer_follow_leads_apply(p_user uuid, p_off boolean, p_by uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare n integer;
begin
  if p_off then
    update galaxy_operations.dialer_access d
       set allowed = false, off_with_leads = true, changed_at = now(), changed_by = p_by, note = 'Off with leads'
     where not d.is_system and d.allowed
       and lower(btrim(d.rm_name)) in (
         select al.agent_raw from public.readymode_agent_aliases al
           join public.agents a on a.id = al.agent_id
          where al.person_type = 'agent' and a.user_id = p_user);
  else
    update galaxy_operations.dialer_access d
       set allowed = true, off_with_leads = false, changed_at = now(), changed_by = p_by, note = null
     where not d.is_system and d.off_with_leads
       and lower(btrim(d.rm_name)) in (
         select al.agent_raw from public.readymode_agent_aliases al
           join public.agents a on a.id = al.agent_id
          where al.person_type = 'agent' and a.user_id = p_user);
  end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function galaxy_operations.dialer_follow_leads_apply(uuid, boolean, uuid) from public, anon, authenticated;

create or replace function galaxy_operations.trg_dialer_follows_leads()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_op = 'INSERT' then
    perform galaxy_operations.dialer_follow_leads_apply(new.user_id, true, new.paused_by);
  else
    perform galaxy_operations.dialer_follow_leads_apply(old.user_id, false, auth.uid());
  end if;
  return null;
end $$;
revoke execute on function galaxy_operations.trg_dialer_follows_leads() from public, anon, authenticated;

drop trigger if exists trg_dialer_follows_leads on galaxy_operations.lead_view_pauses;
create trigger trg_dialer_follows_leads
  after insert or delete on galaxy_operations.lead_view_pauses
  for each row execute function galaxy_operations.trg_dialer_follows_leads();

-- A hand flip on the dialer switch is the owner's call: clear the mark so turning leads back on leaves it alone.
create or replace function public.dialer_access_set(p_uid integer, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  update galaxy_operations.dialer_access set allowed = coalesce(p_on, false), changed_at = now(), changed_by = auth.uid(), note = null,
         off_with_leads = false
   where rm_user_id = p_uid and not is_system;
  if not found then raise exception 'No dialer login %.', p_uid using errcode = '22023'; end if;
  return jsonb_build_object('uid', p_uid, 'allowed', coalesce(p_on, false));
end $function$;

-- Anyone whose leads are already off loses the dialer now too.
select galaxy_operations.dialer_follow_leads_apply(v.user_id, true, v.paused_by) from galaxy_operations.lead_view_pauses v;
