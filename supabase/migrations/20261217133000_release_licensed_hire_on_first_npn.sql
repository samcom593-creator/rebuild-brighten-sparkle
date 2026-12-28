-- Licensed hires with no NPN on file could never reach Ethos, even after a manager added the NPN.
--
-- fn_contracting_request_open parks such a hire as needs_review / licensed_hire_npn_missing. Nothing cleared that
-- review: fn_contracting_intake_core leaves every existing review to a person, and no screen offers one. So a manager
-- saved the NPN, tapped "Add to sheet", was told it saved, and the request stayed at manual_review. 9 hires on 2026-12-17.
--
-- 1. The first valid NPN clears that one review reason, because the missing NPN was the whole reason. Every other
--    review (an email on a different NPN) still waits for a person, and the MGN profile check still holds the send.
-- 2. Saving a first NPN no longer queues an "Update Agent" correction to MGN about someone MGN never received.
-- 3. contracts_workspace returns the NPN from the hire's own application so the board can offer it for checking.
-- 2 and 3 are the live definitions with only those changes. CREATE OR REPLACE keeps the existing grants.

begin;

create or replace function public.fn_release_intake_on_first_npn()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  new.status := 'accepted';
  new.review_reason := null;
  new.license_status := 'licensed';
  return new;
end;
$function$;

revoke all on function public.fn_release_intake_on_first_npn() from public, anon, authenticated;

-- Runs after contracting_intakes_enrich_profile (BEFORE triggers fire in name order).
drop trigger if exists contracting_intakes_release_on_first_npn on public.contracting_intakes;
create trigger contracting_intakes_release_on_first_npn
  before update of npn on public.contracting_intakes
  for each row
  when (old.npn is null and new.npn ~ '^[0-9]{5,10}$'
        and new.status = 'needs_review' and new.review_reason = 'licensed_hire_npn_missing')
  execute function public.fn_release_intake_on_first_npn();

CREATE OR REPLACE FUNCTION public.update_downline_contracting(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin boolean := public.apex_is_admin(); v_actor uuid := public.fn_contracting_caller_agent(); v_uid uuid := auth.uid();
  v_agent uuid; a record; i record; cp record;
  v_first text; v_last text; v_email text; v_phone text; v_npn text; v_pct numeric; v_reason text; v_term boolean;
  v_cur_pct numeric; v_cap numeric; v_sugg text; v_changes text[] := '{}'; v_pii text[] := '{}';
  v_cur_first text; v_cur_last text; v_cur_npn text; v_cur_email text; v_cur_phone text;
  v_level text; v_update uuid; v_other text; v_review jsonb := '[]'::jsonb;
  v_first_npn boolean;
begin
  v_agent := nullif(p->>'agent_id', '')::uuid;
  if v_agent is null then return jsonb_build_object('ok', false, 'field', 'agent_id', 'message', 'agent_id is required.'); end if;
  if not public.fn_contracting_scope_ok(v_agent) then return jsonb_build_object('ok', false, 'field', 'agent_id', 'message', 'That agent is not in your downline.'); end if;
  select ag.* into a from public.agents ag where ag.id = v_agent;
  if a.id is null then return jsonb_build_object('ok', false, 'field', 'agent_id', 'message', 'No such agent.'); end if;
  select * into i from public.contracting_intakes ci where ci.agent_id = v_agent order by created_at desc limit 1;
  select * into cp from public.agent_contract_profile where agent_id = v_agent;

  v_cur_first := coalesce(cp.first_name, i.first_name, split_part(a.display_name, ' ', 1));
  v_cur_last  := coalesce(cp.last_name, i.last_name, nullif(regexp_replace(a.display_name, '^\S+\s*', ''), ''));
  v_cur_npn   := coalesce(nullif(regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g'), ''), i.npn);
  v_cur_email := coalesce(cp.email, i.email, (select lower(email) from public.profiles where user_id = a.user_id limit 1), (select lower(email) from public.profiles where id = a.profile_id limit 1));
  v_cur_phone := coalesce(i.phone_e164, public.fn_normalize_contracting_phone((select phone from public.profiles where user_id = a.user_id limit 1)));
  select contract_pct into v_cur_pct from public.agent_contract_levels where agent_id = v_agent;

  v_first := nullif(btrim(coalesce(p->>'first_name', '')), '');
  v_last  := nullif(btrim(coalesce(p->>'last_name', '')), '');
  v_email := case when nullif(btrim(coalesce(p->>'email', '')), '') is null then null else public.fn_normalize_contracting_email(p->>'email') end;
  v_phone := case when nullif(btrim(coalesce(p->>'phone', '')), '') is null then null else public.fn_normalize_contracting_phone(p->>'phone') end;
  v_npn   := case when nullif(btrim(coalesce(p->>'npn', '')), '') is null then null else public.fn_normalize_contracting_npn(p->>'npn') end;
  v_pct   := nullif(p->>'comp_pct', '')::numeric;
  v_reason := nullif(btrim(coalesce(p->>'reason', '')), '');
  v_term := v_admin and coalesce((p->>'terminate')::boolean, false);

  if nullif(btrim(coalesce(p->>'email', '')), '') is not null and (v_email is null or v_email not like '%_@_%.__%') then
    return jsonb_build_object('ok', false, 'field', 'email', 'message', 'Enter a valid email address.');
  end if;
  if v_email is not null then
    v_sugg := public.fn_email_typo_suggestion(v_email);
    if v_sugg is not null then return jsonb_build_object('ok', false, 'field', 'email', 'message', 'That email domain looks mistyped.', 'suggestion', v_sugg); end if;
  end if;
  if nullif(btrim(coalesce(p->>'phone', '')), '') is not null and v_phone is null then
    return jsonb_build_object('ok', false, 'field', 'phone', 'message', 'Enter a 10-digit US mobile number.');
  end if;
  if nullif(btrim(coalesce(p->>'npn', '')), '') is not null and (v_npn is null or v_npn !~ '^[0-9]{5,10}$') then
    return jsonb_build_object('ok', false, 'field', 'npn', 'message', 'An NPN is 5 to 10 digits.');
  end if;
  if v_npn is not null and v_npn is distinct from v_cur_npn then
    select display_name into v_other from public.agents x where x.nipr_number = v_npn and x.id <> v_agent and x.status <> 'terminated' and not coalesce(x.is_deactivated, false) limit 1;
    if v_other is not null then return jsonb_build_object('ok', false, 'field', 'npn', 'message', 'That NPN already belongs to ' || v_other || '.'); end if;
    if exists (select 1 from public.contracting_intakes x where x.npn = v_npn and x.agent_id is distinct from v_agent) then
      return jsonb_build_object('ok', false, 'field', 'npn', 'message', 'That NPN is already on another contracting record.');
    end if;
  end if;
  if v_pct is not null then
    -- Dec 8 2026 (Sam): any value is accepted; at or above the manager's level is written 5% below them.
    v_pct := least(135, greatest(60, round(v_pct / 5) * 5));
    v_cap := public.fn_contracting_comp_cap(v_actor);
    if v_cap is not null and v_pct >= v_cap then v_pct := greatest(60, v_cap - 5); end if;
    if v_pct is distinct from v_cur_pct and v_reason is null then
      return jsonb_build_object('ok', false, 'field', 'reason', 'message', 'A reason is required to change a comp level.');
    end if;
  end if;
  if v_term and v_reason is null then return jsonb_build_object('ok', false, 'field', 'reason', 'message', 'A reason is required for a termination.'); end if;

  -- Apply identity changes to the contracting truth (never to the login email).
  if (v_first is not null and v_first is distinct from v_cur_first) or (v_last is not null and v_last is distinct from v_cur_last) then
    v_changes := array_append(v_changes, 'name');
    v_pii := array_append(v_pii, ('Name: ' || coalesce(v_first, v_cur_first) || ' ' || coalesce(v_last, v_cur_last)));
  end if;
  if v_email is not null and v_email is distinct from v_cur_email then v_changes := array_append(v_changes, 'email'); v_pii := array_append(v_pii, ('Email: ' || v_email)); end if;
  if v_phone is not null and v_phone is distinct from v_cur_phone then v_changes := array_append(v_changes, 'phone'); v_pii := array_append(v_pii, ('Mobile: ' || '(' || substr(v_phone, 3, 3) || ') ' || substr(v_phone, 6, 3) || '-' || substr(v_phone, 9, 4))); end if;
  if v_npn is not null and v_npn is distinct from v_cur_npn then v_changes := array_append(v_changes, 'npn'); v_pii := array_append(v_pii, ('NPN: ' || v_npn || ' (was ' || coalesce(v_cur_npn, 'blank') || ')')); end if;
  if v_pct is not null and v_pct is distinct from v_cur_pct then v_changes := array_append(v_changes, 'comp'); end if;
  if v_term then v_changes := array_append(v_changes, 'termination'); end if;
  if array_length(v_changes, 1) is null then return jsonb_build_object('ok', false, 'field', 'form', 'message', 'Nothing changed.'); end if;

  insert into public.agent_contract_profile (agent_id, first_name, last_name, email, source, updated_by, updated_at)
  values (v_agent, coalesce(v_first, v_cur_first), coalesce(v_last, v_cur_last), coalesce(v_email, v_cur_email), 'staff', v_uid, now())
  on conflict (agent_id) do update set
    first_name = coalesce(v_first, public.agent_contract_profile.first_name),
    last_name = coalesce(v_last, public.agent_contract_profile.last_name),
    email = coalesce(v_email, public.agent_contract_profile.email),
    updated_by = v_uid, updated_at = now();
  if i.id is not null then
    update public.contracting_intakes set
      first_name = coalesce(v_first, first_name), last_name = coalesce(v_last, last_name),
      email = coalesce(v_email, email), phone_e164 = coalesce(v_phone, phone_e164),
      npn = coalesce(v_npn, npn), updated_at = now()
    where id = i.id;
  end if;
  if v_npn is not null and v_npn is distinct from v_cur_npn then
    update public.agents set nipr_number = v_npn, nipr_verified = false, nipr_verified_at = null where id = v_agent;
  end if;
  if v_pct is not null and v_pct is distinct from v_cur_pct then
    insert into public.agent_contract_levels (agent_id, contract_pct, source, note, set_by, effective_from, updated_at)
    values (v_agent, v_pct, case when v_admin then 'admin_ui' else 'manager_ui' end, v_reason, v_uid, current_date, now())
    on conflict (agent_id) do update set contract_pct = excluded.contract_pct, source = excluded.source, note = excluded.note,
      set_by = excluded.set_by, effective_from = excluded.effective_from, updated_at = now();
    v_level := public.fn_ethos_level_for_pct(v_pct);
  end if;

  -- Queue the Agent Updates row (A:C identity after the change; D:H only the changes).
  -- A sheet row needs an NPN, so MGN has never received someone whose first NPN is being saved now. There is
  -- nothing on their sheet to correct; the New Agent request carries these details.
  v_first_npn := v_cur_npn is null;
  v_cur_npn := coalesce(v_npn, v_cur_npn);
  if v_cur_npn is null then
    return jsonb_build_object('ok', true, 'update_id', null, 'changes', to_jsonb(v_changes), 'queued', false,
      'message', 'Saved on the roster. Not sent to Ethos: the agent has no NPN on file yet.');
  end if;
  if not v_first_npn then
  insert into public.contracting_agent_updates (agent_id, intake_id, npn, first_name, last_name, change_comp_level, change_pii,
      termination_requested, termination_authorized_by, termination_authorized_at, reason, requested_by)
  values (v_agent, i.id, v_cur_npn, coalesce(v_first, v_cur_first), coalesce(v_last, v_cur_last), v_level,
      nullif(array_to_string(v_pii, '; '), ''), v_term, case when v_term then v_uid end, case when v_term then now() end, v_reason, v_uid)
  returning id into v_update;
  insert into public.outbox_events (aggregate_type, aggregate_id, event_type, destination, payload, idempotency_key)
  values ('contracting_update', v_update, 'contracting_update_requested', 'ethos_updates',
          jsonb_build_object('update_id', v_update, 'agent_id', v_agent), 'contracting-update-' || v_update::text)
  on conflict (idempotency_key) do nothing;
  end if;
  insert into public.contracting_case_events (agent_id, carrier_name, action, before, after, actor, source)
  values (v_agent, 'Ethos', 'update',
          jsonb_build_object('pct', v_cur_pct, 'npn', nullif(regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g'), ''), 'email', v_cur_email, 'phone', v_cur_phone),
          jsonb_build_object('kind', 'downline_updated', 'pct', coalesce(v_pct, v_cur_pct), 'npn', v_cur_npn, 'email', coalesce(v_email, v_cur_email), 'phone', coalesce(v_phone, v_cur_phone), 'changes', v_changes, 'update_id', v_update, 'via', 'manager_portal'),
          v_uid, 'staff');
  if v_first_npn then
    return jsonb_build_object('ok', true, 'update_id', null, 'changes', to_jsonb(v_changes), 'queued', false, 'level', v_level, 'comp_pct', v_pct,
      'message', 'NPN saved. Next, verify their MGN profile on Contracts so the Ethos request can go out.');
  end if;
  return jsonb_build_object('ok', true, 'update_id', v_update, 'changes', to_jsonb(v_changes), 'queued', true, 'level', v_level, 'comp_pct', v_pct);
end $function$;

CREATE OR REPLACE FUNCTION public.contracts_workspace()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not galaxy_operations.contracts_leader() then raise exception 'Managers and admins only' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object('on_sheet',exists(select 1 from galaxy_operations.onboarding_mgn_snapshot s
      cross join lateral jsonb_array_elements(s.roster) r where r->>'npn'=b.npn)
      or exists(select 1 from public.contracting_intake_deliveries d where d.intake_id=b.intake_id and d.destination='ethos_sheet'
        and d.state='delivered' and d.receipt->>'layout'='mgn'),
    'ethos_listed',exists(select 1 from public.ethos_callsheet_people e where e.on_ethos and e.in_latest_snapshot
      and (e.agent_id=b.agent_id or e.npn=b.npn)), 'licensed_once',c.licensed_once,
    -- What a licensed hire typed on their own application, shown only while no NPN is on file. A leader checks it and
    -- saves it; nothing copies it across on its own. Same identity rule as fn_contracting_intake_draft: login email.
    'application_npn',case when b.npn is null and c.licensed_once then (
      select regexp_replace(ap.nipr_number,'\D','','g') from public.agents ag
        join auth.users u on u.id=ag.user_id
        join public.applications ap on ap.id=ag.source_application_id and lower(btrim(ap.email))=lower(btrim(u.email))
      where ag.id=b.agent_id and regexp_replace(ap.nipr_number,'\D','','g') ~ '^[0-9]{5,10}$') end,
    'galaxy_profile_ok',c.galaxy_profile_ok,
    'hub_id',c.hub_id,'hub_status',c.hub_status,'hub_checked_at',c.checked_at,'release_carriers',answer.carriers) order by b.display_name),'[]'::jsonb)
  from public.my_contracting_downlines() b
  left join galaxy_operations.contract_profile_checks c on c.agent_id=b.agent_id
  left join lateral (select r.carriers from galaxy_operations.contract_release_answers r
    left join public.contracting_intakes i on i.id=r.intake_id
    where r.agent_id=b.agent_id or r.intake_id=b.intake_id or i.agent_id=b.agent_id
    order by (r.agent_id is not null) desc,r.recorded_at desc limit 1) answer on true);
end;
$function$;

commit;
