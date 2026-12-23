-- A commission level a person approved (agent_contract_levels) must be the level a carrier request asks for.
-- Two gaps let the old number through:
--   1. fn_enrich_contracting_intake copied agents.comp_percentage (column default 60) onto the intake on every
--      insert and every npn/email edit, over the level Sam or a manager had approved.
--   2. Changing a level never touched a request still waiting to go out. The MGN sheet row is written from
--      contracting_intakes.comp_percentage, so a held request would go out at the old percent.
-- Carrier-derived levels (agentlink_carrier_max_*) are what a carrier reported, not an approval: never copied.

create or replace function public.fn_approved_contract_pct(p_agent_id uuid)
returns numeric
language sql
stable security definer
set search_path to 'public'
as $function$
  select l.contract_pct
    from public.agent_contract_levels l
   where l.agent_id = coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id)
     and (l.source in ('admin_ui', 'manager_ui') or l.source like 'sam_directive%');
$function$;
revoke all on function public.fn_approved_contract_pct(uuid) from public, anon, authenticated;
grant execute on function public.fn_approved_contract_pct(uuid) to service_role;

create or replace function public.fn_enrich_contracting_intake()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_agent public.agents%rowtype;
  v_npn text := nullif(regexp_replace(coalesce(new.npn, ''), '\D', '', 'g'), '');
begin
  select a.* into v_agent
  from public.agents a
  left join public.profiles p on p.id = a.profile_id or p.user_id = a.user_id
  where (v_npn is not null
         and regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g') = v_npn)
     or lower(trim(coalesce(p.email, ''))) = lower(trim(new.email))
  order by
    case when v_npn is not null
          and regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g') = v_npn then 0 else 1 end,
    case when a.status = 'active' then 0 else 1 end,
    a.updated_at desc
  limit 1;

  if v_agent.id is not null then
    new.agent_id := v_agent.id;
    -- The approved level wins; the agent row's own field only fills in when nobody approved one.
    new.comp_percentage := coalesce(public.fn_approved_contract_pct(v_agent.id), v_agent.comp_percentage);
    -- The submitter's own claim wins when present; the agent row fills a gap.
    new.license_status := coalesce(new.license_status, v_agent.license_status::text);
    new.license_states := v_agent.license_states;
    new.eo_certificate_url := v_agent.eo_certificate_url;
    new.eo_policy_number := v_agent.eo_policy_number;
    new.eo_expires_at := v_agent.eo_expires_at;
    new.eo_per_claim_limit := v_agent.eo_per_claim_limit;
    new.eo_aggregate_limit := v_agent.eo_aggregate_limit;
    new.eo_deductible := v_agent.eo_deductible;
    new.eft_ready := v_agent.eft_ready;
    new.contracting_contact_name := v_agent.contracting_contact_name;
  end if;
  return new;
end;
$function$;

-- Only requests that have not reached the carrier sheet move. A delivered row is history (a change there goes
-- through Agent Updates), and a needs_review intake may be a different person, so both stay as they are.
create or replace function public.fn_sync_waiting_intake_comp(p_agent_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pct numeric := public.fn_approved_contract_pct(p_agent_id);
  v_canon uuid := coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id);
  v_ids uuid[];
begin
  if v_pct is null then return 0; end if;
  with moved as (
    update public.contracting_intakes ci
       set comp_percentage = v_pct
     where coalesce(public.fn_canonical_agent_id(ci.agent_id), ci.agent_id) = v_canon
       and ci.status = 'accepted'
       and ci.comp_percentage is distinct from v_pct
       and exists (select 1 from public.contracting_intake_deliveries d
                    where d.intake_id = ci.id and d.destination = 'ethos_sheet')
       and not exists (select 1 from public.contracting_intake_deliveries d
                        where d.intake_id = ci.id and d.destination = 'ethos_sheet'
                          and d.state in ('delivered', 'accepted', 'attempting', 'unknown_outcome'))
    returning ci.id
  )
  select array_agg(id) into v_ids from moved;
  if v_ids is null then return 0; end if;
  update public.contracting_ethos_approvals ap
     set approved_comp_level = public.fn_ethos_level_for_pct(v_pct)
   where ap.intake_id = any(v_ids)
     and ap.approved_comp_level is distinct from public.fn_ethos_level_for_pct(v_pct);
  return cardinality(v_ids);
end;
$function$;
revoke all on function public.fn_sync_waiting_intake_comp(uuid) from public, anon, authenticated;
grant execute on function public.fn_sync_waiting_intake_comp(uuid) to service_role;

create or replace function public.trg_fn_sync_waiting_intake_comp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.fn_sync_waiting_intake_comp(new.agent_id);
  return null;
end;
$function$;
revoke all on function public.trg_fn_sync_waiting_intake_comp() from public, anon, authenticated;

drop trigger if exists trg_sync_waiting_intake_comp on public.agent_contract_levels;
create trigger trg_sync_waiting_intake_comp
  after insert or update of contract_pct, source on public.agent_contract_levels
  for each row execute function public.trg_fn_sync_waiting_intake_comp();

-- Catch up the requests already waiting.
select public.fn_sync_waiting_intake_comp(l.agent_id) from public.agent_contract_levels l;
