-- Dec 8 2026 (Sam, before the 10 a.m. agency meeting): hiring is easier.
--  1. A hiring agent picks ANY comp for their recruit. If it is at or above the hiring agent's own level, the
--     sheet gets 5% below the hiring agent (never a rejection). Off-grid values round to the Ethos 5% grid.
--  2. A hiring agent who is not Ethos-contracted (no NPN on file, or no contract level on record) cannot be an
--     Ethos upline: the recruit is contracted directly under the principal (Samuel James). The hiring agent's
--     team keeps the sub-agency label and the receipt names them (`hiring_agent_id`).
--  3. The hiring agent may leave a free comment (`note`, 500 chars) that rides on the approval record.
--  4. A manager whose hierarchy has written $50,000 names their own team (sub-agency label on the sheet).
-- The two contracting functions were last defined by hand against production (galaxy_operations direct-referral
-- lane), so this migration patches the DEPLOYED text instead of restating a stale copy. Idempotent: a snippet that
-- is already patched is skipped; a snippet that is neither present nor patched raises.

do $do$
declare d text;
  procedure_sig text := 'public.submit_downline_contracting(jsonb, boolean)';
  o text; n text; i int := 0;
  pairs text[][] := array[
    [$o$  v_review jsonb := '[]'::jsonb; v_uid uuid := auth.uid();
  r record;
begin$o$, $n$  v_review jsonb := '[]'::jsonb; v_uid uuid := auth.uid();
  r record;
  v_note text; v_hiring uuid; v_hiring_name text; v_prov text; v_clamped numeric;
begin$n$],
    [$o$  v_head := v_admin and coalesce((p->>'sub_agent_head')::boolean, false);
$o$, $n$  v_head := v_admin and coalesce((p->>'sub_agent_head')::boolean, false);
  v_note := left(nullif(btrim(coalesce(p->>'note', '')), ''), 500);
$n$],
    [$o$  v_label := public.fn_contracting_sub_agency_label(v_upline);

  -- NPN identity.$o$, $n$  -- Dec 8 2026 (Sam): a hiring agent who is not Ethos-contracted (no NPN, or no contract level on record) cannot be
  -- an Ethos upline. The recruit is contracted directly under the principal; the hiring agent's team keeps the label.
  if not v_direct_referral and galaxy_operations.ethos_direct_principal_agent() is not null
     and v_upline <> galaxy_operations.ethos_direct_principal_agent() then
    select x.provenance into v_prov from public.fn_agent_contract_pct(v_upline) x limit 1;
    if coalesce(v_upline_npn, '') !~ '^[0-9]{5,10}$' or coalesce(v_prov, 'unknown') = 'unknown' then
      v_hiring := v_upline; v_hiring_name := v_upline_name;
      v_upline := galaxy_operations.ethos_direct_principal_agent();
      select a.display_name, a.nipr_number into v_upline_name, v_upline_npn from public.agents a where a.id = v_upline;
      v_direct_referral := true;
      v_review := v_review || jsonb_build_object('code', 'contracted_under_owner',
        'message', v_hiring_name || ' is not Ethos-contracted yet, so this agent is contracted directly under ' || v_upline_name || ' and still counts on ' || v_hiring_name || '''s team.');
    end if;
  end if;
  v_label := public.fn_contracting_sub_agency_label(coalesce(v_hiring, v_upline));

  -- NPN identity.$n$],
    [$o$  if v_pct < 60 or v_pct > 135 or v_pct <> round(v_pct / 5) * 5 then
    return jsonb_build_object('ok', false, 'verdict', 'needs_fix', 'field', 'comp_pct', 'message', 'Comp must be a multiple of 5 between 60 and 135 (Level 12 to Level 27).');
  end if;$o$, $n$  -- Dec 8 2026 (Sam): take whatever the hiring agent typed; the sheet gets the nearest grid value.
  v_pct := least(135, greatest(60, round(v_pct / 5) * 5));$n$],
    [$o$  if v_cap is not null and v_pct > v_cap then
    return jsonb_build_object('ok', false, 'verdict', 'needs_fix', 'field', 'comp_pct', 'message', 'You can set up to ' || v_cap::text || '% (your own level).', 'cap_pct', v_cap);
  end if;$o$, $n$  -- Dec 8 2026 (Sam): at or above the hiring agent's level is written 5% below them, never rejected.
  if v_cap is not null and v_pct >= v_cap then
    v_clamped := greatest(60, v_cap - 5);
    if v_clamped <> v_pct then
      v_review := v_review || jsonb_build_object('code', 'comp_set_below_upline', 'requested_pct', v_pct, 'cap_pct', v_cap,
        'message', 'Written at ' || v_clamped::text || '%: 5% below the ' || v_cap::text || '% level of the person hiring.');
    end if;
    v_pct := v_clamped;
  end if;$n$],
    [$o$coalesce(' · ' || v_reason, ''),
      'attested'$o$, $n$coalesce(' · ' || v_reason, '') || coalesce(' · Note: ' || v_note, ''),
      'attested'$n$],
    [$o$'npn', v_npn, 'review', v_review);$o$, $n$'npn', v_npn, 'review', v_review, 'hiring_agent_id', v_hiring, 'note', v_note);$n$]
  ];
begin
  d := pg_get_functiondef(procedure_sig::regprocedure);
  for i in 1..array_length(pairs, 1) loop
    o := pairs[i][1]; n := pairs[i][2];
    if position(o in d) > 0 then d := replace(d, o, n);
    elsif position(n in d) = 0 then raise exception 'submit_downline_contracting: snippet % not found and not already patched', i;
    end if;
  end loop;
  execute d;
end $do$;

do $do$
declare d text; o text; n text; i int;
  pairs text[][] := array[
    [$o$    if v_pct < 60 or v_pct > 135 or v_pct <> round(v_pct / 5) * 5 then
      return jsonb_build_object('ok', false, 'field', 'comp_pct', 'message', 'Comp must be a multiple of 5 between 60 and 135 (Level 12 to Level 27).');
    end if;
    v_cap := public.fn_contracting_comp_cap(v_actor);
    if v_cap is not null and v_pct > v_cap then
      return jsonb_build_object('ok', false, 'field', 'comp_pct', 'message', 'You can set up to ' || v_cap::text || '% (your own level).', 'cap_pct', v_cap);
    end if;$o$, $n$    -- Dec 8 2026 (Sam): any value is accepted; at or above the manager's level is written 5% below them.
    v_pct := least(135, greatest(60, round(v_pct / 5) * 5));
    v_cap := public.fn_contracting_comp_cap(v_actor);
    if v_cap is not null and v_pct >= v_cap then v_pct := greatest(60, v_cap - 5); end if;$n$],
    [$o$'queued', true, 'level', v_level);$o$, $n$'queued', true, 'level', v_level, 'comp_pct', v_pct);$n$]
  ];
begin
  d := pg_get_functiondef('public.update_downline_contracting(jsonb)'::regprocedure);
  for i in 1..array_length(pairs, 1) loop
    o := pairs[i][1]; n := pairs[i][2];
    if position(o in d) > 0 then d := replace(d, o, n);
    elsif position(n in d) = 0 then raise exception 'update_downline_contracting: snippet % not found and not already patched', i;
    end if;
  end loop;
  execute d;
end $do$;

-- ── Team names: a hierarchy that has written $50,000 names itself ──────────────────────────────────────
create unique index if not exists contracting_sub_agency_labels_manager_uidx on public.contracting_sub_agency_labels (manager_agent_id);

create or replace function public.my_team_name_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_agent uuid := public.fn_contracting_caller_agent(); v_admin boolean := public.apex_is_admin();
  v_total numeric := 0; v_members int := 0; v_name text; v_threshold numeric := 50000; v_is_mgr boolean := false;
begin
  if v_agent is null then return jsonb_build_object('ok', false, 'error', 'No agent record is linked to your login.'); end if;
  select coalesce(a.is_manager, false) into v_is_mgr from public.agents a where a.id = v_agent;
  with tree as (select h.member from public.fn_hierarchy_first_hops(array[v_agent]) h union select v_agent)
  select count(*) - 1,
         coalesce((select sum(p.annual_premium) from public.v_production_canonical p where p.agent_id in (select member from tree)), 0)
    into v_members, v_total from tree;
  select l.label into v_name from public.contracting_sub_agency_labels l where l.manager_agent_id = v_agent;
  return jsonb_build_object('ok', true, 'agent_id', v_agent, 'is_manager', v_is_mgr or v_admin, 'name', v_name,
    'total_ap', round(v_total, 2), 'threshold', v_threshold, 'unlocked', v_admin or v_total >= v_threshold,
    'remaining', round(greatest(0, v_threshold - v_total), 2), 'members', v_members);
end $$;
revoke all on function public.my_team_name_status() from public, anon;
grant execute on function public.my_team_name_status() to authenticated, service_role;

create or replace function public.set_my_team_name(p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_agent uuid := public.fn_contracting_caller_agent(); v_name text; s jsonb;
begin
  s := public.my_team_name_status();
  if not coalesce((s->>'ok')::boolean, false) then return s; end if;
  if not coalesce((s->>'is_manager')::boolean, false) then return jsonb_build_object('ok', false, 'error', 'Only a manager can name a team.'); end if;
  if not coalesce((s->>'unlocked')::boolean, false) then return jsonb_build_object('ok', false, 'error', 'Your hierarchy unlocks a team name at $50,000 written.'); end if;
  v_name := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  if v_agent in (select a.id from public.agents a where a.nipr_number = public.fn_ethos_principal_npn()) then
    return jsonb_build_object('ok', false, 'error', 'The agency label is fixed.');
  end if;
  if v_name = '' then
    delete from public.contracting_sub_agency_labels where manager_agent_id = v_agent;
    return public.my_team_name_status();
  end if;
  if length(v_name) < 2 or length(v_name) > 40 or v_name !~ '^[A-Za-z0-9][A-Za-z0-9 &''.-]*$' then
    return jsonb_build_object('ok', false, 'error', 'Use 2 to 40 letters, numbers, spaces, & . '' or -.');
  end if;
  if exists (select 1 from public.contracting_sub_agency_labels l where lower(l.label) = lower(v_name) and l.manager_agent_id <> v_agent) then
    return jsonb_build_object('ok', false, 'error', 'That team name is taken.');
  end if;
  insert into public.contracting_sub_agency_labels (manager_agent_id, label, updated_at, updated_by)
  values (v_agent, v_name, now(), auth.uid())
  on conflict (manager_agent_id) do update set label = excluded.label, updated_at = now(), updated_by = excluded.updated_by;
  return public.my_team_name_status();
end $$;
revoke all on function public.set_my_team_name(text) from public, anon;
grant execute on function public.set_my_team_name(text) to authenticated;
