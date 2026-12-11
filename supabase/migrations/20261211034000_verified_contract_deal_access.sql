-- Record the carrier contract used for every new agent submission.
begin;
set local lock_timeout = '2s';

create or replace function galaxy_operations.verified_carrier_contract(p_agent uuid, p_carrier uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select from public.agents a
    where a.id=p_agent and a.user_id is not null and a.status::text='active'
      and not coalesce(a.is_inactive,false) and not coalesce(a.is_deactivated,false)
      and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
      and exists (
        select from public.carriers c
        where (p_carrier is null or c.id=p_carrier) and (
          exists (select from public.v_contracting_carrier_cases v
            where v.agent_id=a.id and v.match_basis in ('agentlink_id','email')
              and public.repost_carrier_key(v.carrier_name)=public.repost_carrier_key(c.name)
              and v.lifecycle='verified_ready_to_write')
          or exists (select from public.agentlink_contracts ac
            where ac.agent_id=a.id and ac.carrier_id=c.id and lower(ac.status)='active')
          or exists (select from public.contract_review_marks m
            join public.contract_review_config cfg on cfg.singleton and cfg.version=m.version
            join public.contract_review_carriers k on k.carrier_key=m.carrier_key
            where m.agent_id=a.id and k.carrier_id=c.id)
          or (lower(c.name)='ethos' and exists (
            select from public.ethos_sheet_person_state s
            where s.in_hierarchy and s.npn=nullif(regexp_replace(a.nipr_number,'[^0-9]','','g'),'')
          ))
        )
      )
  )
$$;
revoke all on function galaxy_operations.verified_carrier_contract(uuid,uuid) from public, anon, authenticated;

alter table public.deals add column if not exists contract_writer_agent_id uuid references public.agents(id);

create or replace function galaxy_operations.guard_deal_contract()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  writer uuid;
begin
  -- Database imports without an interactive submitter remain carrier evidence.
  if actor is null and new.submitted_by_user_id is null then
    if tg_op='INSERT' and new.source::text='apex' then
      raise exception 'A verified submitter is required.' using errcode='42501';
    end if;
    return new;
  end if;
  if tg_op='UPDATE' then
    if old.posted_at is not null and lower(coalesce(old.status,'')) <> 'draft' then
      if actor is not null and (new.posted_at is null or lower(coalesce(new.status,''))='draft') then
        raise exception 'A posted deal cannot be changed back to a draft.' using errcode='42501';
      end if;
      if (new.agent_id,new.carrier_id,new.submitted_by_user_id,new.contract_writer_agent_id)
          is not distinct from (old.agent_id,old.carrier_id,old.submitted_by_user_id,old.contract_writer_agent_id) then
        if new.policy_number is not distinct from old.policy_number or actor is null then return new; end if;
        writer := coalesce(old.contract_writer_agent_id,old.agent_id);
      elsif actor is not null then
        raise exception 'Contact operations to correct the writer or carrier on a posted deal.' using errcode='42501';
      end if;
    end if;
  end if;
  if lower(coalesce(new.status,''))='draft' and new.posted_at is null then return new; end if;
  if actor is not null and writer is null then
    if new.submitted_by_user_id is not null and new.submitted_by_user_id <> actor then
      raise exception 'The submitting account must match the signed-in account.' using errcode='42501';
    end if;
    new.submitted_by_user_id := actor;
    if not exists (select from public.agents a where a.id=new.agent_id and a.user_id=actor)
       and not public.apex_is_admin() then
      raise exception 'Submit the deal under your own account.' using errcode='42501';
    end if;
  end if;
  writer := coalesce(writer,nullif(current_setting('galaxy.disclosed_contract_writer',true),'')::uuid,new.agent_id);
  if new.carrier_id is null or not galaxy_operations.verified_carrier_contract(new.agent_id,new.carrier_id) then
    raise exception 'Use Flip deal to refer this client to a verified writer. The writer must submit the sale.' using errcode='42501';
  end if;
  if writer<>new.agent_id and not galaxy_operations.verified_carrier_contract(writer,new.carrier_id) then
    raise exception 'A verified Galaxy contract for this carrier is required. For a shared sale, name the contracted writer and select their portal.' using errcode='42501';
  end if;
  if exists (
    select from public.carrier_book_policies b join public.carriers c on c.id=new.carrier_id
    join public.agents listed on listed.id=b.agent_id join public.agents expected on expected.id=writer
    where public.repost_carrier_key(b.carrier)=public.repost_carrier_key(c.name)
      and public.repost_policy_key(new.policy_number) is not null
      and public.fn_carrier_pn_key(b.policy_number)=public.repost_policy_key(new.policy_number)
      and coalesce(listed.canonical_agent_id,listed.id)<>coalesce(expected.canonical_agent_id,expected.id)
  ) then
    raise exception 'The carrier lists another writer for this policy. Disclose the contracted writer before posting.' using errcode='42501';
  end if;
  new.contract_writer_agent_id := writer;
  return new;
end $$;
revoke all on function galaxy_operations.guard_deal_contract() from public,anon,authenticated;
create trigger guard_deal_contract before insert or update of agent_id,carrier_id,submitted_by_user_id,contract_writer_agent_id,status,posted_at,policy_number
  on public.deals for each row execute function galaxy_operations.guard_deal_contract();

-- The existing-deal shortcut and partner confirmations write this same table.
create or replace function galaxy_operations.verify_deal_split_contracts()
returns trigger language plpgsql security definer set search_path='' as $$
declare sale public.deals%rowtype;
begin
  select * into strict sale from public.deals where id=new.deal_id;
  if sale.carrier_id is null or sale.agent_id is distinct from new.posting_agent_id
     or not galaxy_operations.verified_carrier_contract(new.posting_agent_id,sale.carrier_id)
     or not galaxy_operations.verified_carrier_contract(new.partner_agent_id,sale.carrier_id) then
    raise exception 'Both producers need a verified contract for a commission split. Use Flip deal for referrals.' using errcode='42501';
  end if;
  if new.used_partner_portal and sale.contract_writer_agent_id is not null
     and new.partner_agent_id<>sale.contract_writer_agent_id then
    raise exception 'The named portal differs from the recorded writing contract. Contact operations.' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.verify_deal_split_contracts() from public,anon,authenticated;
create trigger verify_deal_split_contracts before insert or update of posting_agent_id,partner_agent_id,partner_posted_at,used_partner_portal
  on public.deal_comp_splits for each row execute function galaxy_operations.verify_deal_split_contracts();

CREATE OR REPLACE FUNCTION public.submit_apex_deal(p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_explicit boolean := coalesce(p_payload->>'splitPartnerAgentId', '') <> '';
  v_own uuid;
  v_agent uuid;
  v_partner uuid;
  v_carrier uuid;
  v_dob date;
  v_sale date;
  v_pct numeric;
  v_using_partner boolean;
  v_policy text;
  v_policy_key text;
  v_lock_key text;
  v_writer uuid;
  v_split public.deal_comp_splits;
  v_name text;
  v_phone text;
  v_deal uuid;
  v_matches uuid[];
  v_receipt jsonb;
  v_draft public.deal_drafts;
  v_annual numeric;
  v_auto_deal uuid;
  v_auto_writer uuid;
  v_strength text;
  v_matched text;
  v_proven boolean := false;
  v_partner_portal boolean := false;
begin
  if v_user is null or public.fn_user_login_blocked(v_user) or public.fn_user_is_suspended(v_user) then
    raise exception 'An eligible authenticated account is required' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 100000 then
    raise exception 'A valid bounded deal payload and retry key are required' using errcode = '22023';
  end if;
  select a.id into v_own from public.agents a where a.user_id = v_user order by a.created_at limit 1;
  v_agent := coalesce(p_agent_id, v_own);
  if v_agent is null then
    raise exception 'Deal agent selection is outside your posting scope' using errcode = '42501';
  end if;

  if v_agent is distinct from v_own and not public.apex_is_admin() then
    raise exception 'Submit the deal under your own account.' using errcode='42501';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_idempotency_key::text, 0)) then
    return jsonb_build_object('ok', false, 'status', 'in_progress');
  end if;
  select * into v_draft from public.deal_drafts k
   where k.owner_user_id = v_user and k.idempotency_key = p_idempotency_key;
  if v_draft.deal_id is not null then
    select * into v_split from public.deal_comp_splits
      where deal_id=v_draft.deal_id and partner_agent_id=v_agent;
    if found then
      return jsonb_build_object('ok',true,'status','shared_recorded','dealId',v_draft.deal_id,
        'replayed',true,'downstreamState','shared_deal_linked','compSplit',true,
        'partnerInitiated',v_split.partner_initiated,'sharePending',v_split.posting_share_percent is null,
        'autoShared',v_split.auto_shared_at is not null,'yourSharePercent',100-v_split.posting_share_percent,
        'sharedWith',(select a.display_name from public.agents a where a.id=v_split.posting_agent_id));
    end if;
  end if;
  if exists (select 1 from public.deals d where d.submitted_by_user_id = v_user and d.idempotency_key = p_idempotency_key) then
    return public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  end if;

  begin
    v_partner := nullif(p_payload->>'splitPartnerAgentId', '')::uuid;
    v_carrier := (p_payload->>'carrierId')::uuid;
    v_dob := (p_payload->>'clientDob')::date;
    v_sale := (p_payload->>'applicationDate')::date;
    v_pct := nullif(p_payload->>'splitSharePercent', '')::numeric;
    v_using_partner := coalesce((p_payload->>'splitUsePartnerPortal')::boolean, false);
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Complete the shared deal details' using errcode = '22023';
  end;
  begin
    v_annual := nullif(btrim(p_payload->>'annualizedPaidPremium'), '')::numeric;
  exception when others then v_annual := null;
  end;
  if v_carrier is null or not galaxy_operations.verified_carrier_contract(v_agent,v_carrier) then
    raise exception 'Use Flip deal to refer this client to a verified writer. The writer must submit the sale.' using errcode='42501';
  end if;
  if v_explicit and v_pct is not null and (v_pct not between 0.01 and 99.99 or round(v_pct, 2) <> v_pct) then
    raise exception 'Enter your agreed production share between 0.01 and 99.99 percent' using errcode = '22023';
  end if;
  if v_explicit and not exists (
    select 1 from public.agents a
    where a.id = v_partner and a.id <> coalesce(public.fn_canonical_agent_id(v_agent), v_agent)
      and a.user_id is not null and a.user_id <> (select b.user_id from public.agents b where b.id=v_agent)
      and a.canonical_agent_id is null and a.status::text = 'active'
      and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
      and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
      and not public.fn_agent_is_suspended(a.id) and not public.fn_agent_is_roster_excluded(a.id)
      and public.fn_agent_subagency(a.id) is not distinct from public.fn_agent_subagency(v_agent)
  ) then
    raise exception 'Select an eligible split partner' using errcode = '22023';
  end if;

  if v_explicit and not exists (
    select 1 from public.agents a where a.id=v_agent and a.user_id is not null
      and a.status::text='active' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and not public.fn_agent_is_suspended(a.id) and not public.fn_agent_is_roster_excluded(a.id)
      and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
  ) then raise exception 'Select an eligible posting agent' using errcode='42501'; end if;

  v_policy := public.fn_normalize_policy_number(p_payload->>'policyNumber');
  v_name := public.deal_coverage_name(p_payload->>'clientFirstName', p_payload->>'clientLastName');
  v_phone := public.deal_coverage_phone(p_payload->>'clientPhone');
  v_policy_key := public.repost_policy_key(v_policy);

  -- Acquire coverage first as the native writer does, then the repost trigger's
  -- insured, phone and policy locks in its exact order. This also covers a
  -- concurrent first post where only one participant selected Comp split.
  if v_carrier is not null and v_dob is not null then
    perform pg_advisory_xact_lock(hashtextextended('deal-coverage:' || v_carrier::text || ':' || v_dob::text, 0));
  end if;
  for v_lock_key in select distinct k from unnest(array[
        'phone:' || public.consumer_phone10(p_payload->>'clientPhone'),
        'policy:' || v_policy_key,
        'insured:' || public.fn_carrier_name_key(concat_ws(' ',p_payload->>'clientFirstName',p_payload->>'clientLastName')) || ':' || v_dob::text
      ]) keys(k) where k is not null order by k loop
    perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:' || v_lock_key,0));
  end loop;
  -- Enough matching client data stands in for choosing the partner by hand. A
  -- hand-picked partner is kept unless the match names that same agent.
  select m.deal_id, m.writer_agent_id into v_auto_deal, v_auto_writer
  from public.deal_share_match(v_agent, v_carrier, v_dob, v_sale, v_policy, v_name, v_phone, v_annual) m;
  if v_auto_deal is not null and not v_explicit and not exists (
    select from public.deal_comp_splits s where s.deal_id=v_auto_deal and s.partner_agent_id=v_agent
  ) then
    raise exception 'Name the agent who wrote this shared deal before submitting it.' using errcode='42501';
  end if;
  if v_auto_deal is not null and (not v_explicit or v_auto_writer = v_partner) then
    v_explicit := true;
    v_partner := v_auto_writer;
    v_matches := array[v_auto_deal];
  end if;
  if not v_explicit and not exists (
    select 1 from public.deal_comp_splits s where s.partner_agent_id = v_agent
  ) then
    return public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  end if;
  if v_carrier is null or v_dob is null or v_sale is null or v_name = '' or length(v_phone) < 10 then
    raise exception 'Complete the insured, carrier and sale date before posting a shared deal' using errcode = '22023';
  end if;

  -- Only search sales by the selected writer, or invitations addressed to the
  -- caller. Never let a different nonempty policy match by client information.
  if v_matches is null then
  select coalesce(array_agg(d.id) filter (where v_policy<>'' and nullif(btrim(d.policy_number),'') is not null),
                  array_agg(d.id)) into v_matches
  from public.deals d join public.agents w on w.id=d.agent_id
  where d.carrier_id=v_carrier and d.source::text='apex_native' and d.posted_at is not null
    and d.duplicate_of_deal_id is null and lower(coalesce(d.status,'')) <> 'draft'
    and (case when v_explicit then d.agent_id=v_partner or w.canonical_agent_id=v_partner
              else exists (select from public.deal_comp_splits s where s.deal_id=d.id
                      and s.posting_agent_id=d.agent_id and s.partner_agent_id=v_agent) end)
    and (
      (v_policy <> '' and ((v_policy_key is not null and public.repost_policy_key(d.policy_number)=v_policy_key)
          or (v_policy_key is null and lower(btrim(d.policy_number))=lower(v_policy))))
      or ((v_policy='' or nullif(btrim(d.policy_number),'') is null)
          and d.application_date=v_sale and d.client_dob=v_dob
          and (public.deal_coverage_name(d.client_first_name,d.client_last_name)=v_name
               or public.deal_coverage_phone(d.client_phone)=v_phone))
    );
  end if;

  -- If the supplied issued number belongs to a different writer, never let
  -- a weaker pending-number match attach the claimant to the wrong sale.
  if v_explicit and v_policy <> '' and not exists (
    select from public.deals d where d.id=any(v_matches) and nullif(btrim(d.policy_number),'') is not null
  ) and exists (
    select from public.deals d join public.agents w on w.id=d.agent_id where d.carrier_id=v_carrier
      and coalesce(w.canonical_agent_id,w.id) not in (v_partner,coalesce(public.fn_canonical_agent_id(v_agent),v_agent))
      and d.source::text='apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
      and lower(coalesce(d.status,'')) <> 'draft'
      and ((v_policy_key is not null and public.repost_policy_key(d.policy_number)=v_policy_key)
           or (v_policy_key is null and lower(btrim(d.policy_number))=lower(v_policy)))
  ) then
    raise exception 'This policy is already posted by a different agent than the one you selected. Choose the agent who posted it.' using errcode='22023';
  end if;
  if cardinality(v_matches)>1 then
    raise exception 'More than one posted deal matches. Enter the exact policy number.' using errcode='22023';
  end if;
  if cardinality(v_matches)=1 then
    v_deal := v_matches[1];
    select d.agent_id into strict v_writer from public.deals d where d.id=v_deal for update;
    if not galaxy_operations.verified_carrier_contract(
      (select coalesce(d.contract_writer_agent_id,d.agent_id) from public.deals d where d.id=v_deal), v_carrier) then
      raise exception 'The writer needs a verified Galaxy contract for this carrier.' using errcode='42501';
    end if;
    select e.strength, e.matched_on into v_strength, v_matched
    from public.deal_share_evidence(v_deal, v_dob, v_sale, v_policy, v_name, v_phone, v_annual) e;
    v_proven := coalesce(v_strength = 'proven', false);
    select * into v_split from public.deal_comp_splits where deal_id=v_deal for update;
    if not found and v_explicit then
      if exists (select from public.deal_split_declined_claims where deal_id=v_deal and partner_agent_id=v_agent) then
        raise exception 'The writer removed this assist. Ask the writer to add you if this was a shared sale.' using errcode='22023';
      end if;
      -- Proof only a participant holds allocates the AP at once: the partner's
      -- stated share, never more than half. Weaker matches wait for the writer.
      insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,posting_share_percent,
          used_partner_portal,partner_posted_at,partner_initiated,partner_proposed_share_percent,
          auto_shared_at,auto_matched_on)
        values(v_deal,v_writer,v_agent,case when v_proven then 100-least(coalesce(v_pct,50),50) end,false,now(),true,v_pct,
          case when v_proven then now() end,v_matched) on conflict(deal_id) do nothing;
      select * into v_split from public.deal_comp_splits where deal_id=v_deal for update;
    end if;
    if v_split.posting_agent_id is distinct from v_writer or v_split.partner_agent_id is distinct from v_agent then
      raise exception 'This deal already has a comp split with another agent. Ask your manager to correct it.' using errcode='22023';
    end if;
    -- An earlier unconfirmed claim that now arrives with proof is allocated too.
    if v_proven and v_split.partner_initiated and v_split.posting_share_percent is null then
      update public.deal_comp_splits
        set posting_share_percent=100-least(coalesce(partner_proposed_share_percent,v_pct,50),50),
            auto_shared_at=now(), auto_matched_on=v_matched, partner_posted_at=coalesce(partner_posted_at,now())
        where deal_id=v_deal returning * into v_split;
    end if;
    -- A second attempt with a new retry key must not change proposed or confirmed terms.
    if v_split.partner_posted_at is null or
        (not v_split.partner_initiated and v_split.posting_share_percent is null and v_pct is not null) then
      update public.deal_comp_splits
        set partner_posted_at=coalesce(partner_posted_at,now()),
            posting_share_percent=case when partner_initiated then posting_share_percent
                                      else coalesce(posting_share_percent,100-v_pct) end
        where deal_id=v_deal returning * into v_split;
    end if;
    insert into public.deal_drafts (owner_user_id,idempotency_key,current_section,payload,status,deal_id)
    values(v_user,p_idempotency_key,'review',p_payload,'submitted',v_deal)
    on conflict(owner_user_id,idempotency_key) do update
      set payload=excluded.payload,current_section='review',status='submitted',deal_id=v_deal,updated_at=now();
    return jsonb_build_object('ok',true,'status','shared_recorded','dealId',v_deal,'downstreamState','shared_deal_linked',
      'compSplit',true,'partnerInitiated',v_split.partner_initiated,'sharePending',v_split.posting_share_percent is null,
      'autoShared',v_split.auto_shared_at is not null,'yourSharePercent',100-v_split.posting_share_percent,
      'sharedWith',(select a.display_name from public.agents a where a.id=v_split.posting_agent_id));
  end if;

  -- Sam 2026-12-10: the carrier may already list this sale under the split partner the poster
  -- named (the app went through the partner's portal). That record does not block the post, and
  -- it marks the split as written through the partner's portal.
  if v_explicit and v_partner is not null then
    select exists(select 1 from public.policy_repost_holds_for(public.consumer_phone10(p_payload->>'clientPhone'),
        v_policy_key, public.fn_carrier_name_key(concat_ws(' ',p_payload->>'clientFirstName',p_payload->>'clientLastName')),
        v_dob, false) h
      where h.owner_id = v_partner and h.source_name not in ('deals','client_leads')
        and v_policy_key is not null and h.policy_key = v_policy_key) into v_partner_portal;
    if v_using_partner or v_partner_portal then
      perform set_config('galaxy.disclosed_contract_writer',v_partner::text,true);
    end if;
    perform set_config('galaxy.split_partner_hold', v_partner::text, true);
  end if;
  v_receipt := public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  perform set_config('galaxy.disclosed_contract_writer','',true);
  perform set_config('galaxy.split_partner_hold', '', true);
  if v_explicit and v_receipt->>'dealId' is not null and exists (
    select 1 from public.deals d where d.id::text = v_receipt->>'dealId'
      and d.source::text = 'apex_native' and d.agent_id = v_agent
      and d.carrier_id = v_carrier and d.client_dob = v_dob
      and public.deal_coverage_name(d.client_first_name, d.client_last_name) = v_name
      and public.deal_coverage_phone(d.client_phone) = v_phone
  ) then
    insert into public.deal_comp_splits (deal_id, posting_agent_id, partner_agent_id, posting_share_percent, used_partner_portal)
    values ((v_receipt->>'dealId')::uuid, v_agent, v_partner, v_pct, v_using_partner or v_partner_portal)
    on conflict (deal_id) do update
      set posting_share_percent = excluded.posting_share_percent
      where deal_comp_splits.posting_agent_id = excluded.posting_agent_id
        and deal_comp_splits.partner_agent_id = excluded.partner_agent_id
        and deal_comp_splits.posting_share_percent is null and excluded.posting_share_percent is not null;
    if exists (select 1 from public.deal_comp_splits s where s.deal_id::text = v_receipt->>'dealId'
      and s.posting_agent_id = v_agent and s.partner_agent_id = v_partner) then
      v_receipt := v_receipt || jsonb_build_object('compSplit', true);
    end if;
  end if;
  return v_receipt;
end;
$function$;

create or replace function galaxy_operations.deal_proof_rows(p_days integer default 30)
returns table (
  deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date,
  annual_premium numeric, proof text, why text, written_under text, lead_origin text, talk_seconds integer
)
language sql stable security definer set search_path = '' as $$
  select r.deal_id, r.agent_id, r.agent_name, r.client, r.carrier, r.policy_number, r.posted_on, r.annual_premium,
         case when (r.state='other_code' or r.reason='match_other_code') and not declared.partner_matches then 'none'
              when r.state in ('on_file', 'other_code') then 'carrier'
              -- the carrier lists the same premium, week and first name under another number or code
              when r.reason in ('number_mistyped', 'match_other_code') then 'carrier'
              when r.reason = 'too_new' then 'waiting'
              when coalesce(t.talk_seconds, 0) >= 600 then 'call'
              else 'none' end as proof,
         case when (r.state='other_code' or r.reason='match_other_code') and not declared.partner_matches then 'undisclosed_writer'
              when r.state in ('on_file', 'other_code') or r.reason in ('number_mistyped', 'match_other_code')
              then null else r.reason end as why,
         r.written_under,
         coalesce(o.origin, 'unknown') as lead_origin,
         coalesce(t.talk_seconds, 0)::int as talk_seconds
    from public.carrier_coverage_rows(p_days, null) r
    join public.deals d on d.id = r.deal_id
    cross join lateral (select exists (
      select from public.carrier_book_policies b
      where b.site_deal_id=d.id and b.agent_id is not null and (
        b.agent_id=d.contract_writer_agent_id or exists (
          select from public.deal_comp_splits s where s.deal_id=d.id and s.used_partner_portal and s.partner_agent_id=b.agent_id))
    ) as partner_matches) declared
    left join galaxy_operations.deal_lead_origin o on o.deal_id = r.deal_id
    left join lateral (
      select max(c.duration_seconds) as talk_seconds
        from public.readymode_dialer_calls c
       where c.lead_phone10 = nullif(right(regexp_replace(coalesce(d.client_phone, ''), '\D', '', 'g'), 10), '')
         and c.call_started_at between coalesce(d.posted_at, d.created_at) - interval '14 days'
                                   and coalesce(d.posted_at, d.created_at) + interval '2 days'
    ) t on true
   where d.duplicate_of_deal_id is null;
$$;
CREATE OR REPLACE FUNCTION public.galaxy_my_dialer_session()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  r public.dialer_agent_logins%rowtype;
  v_camps text[];
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select l.* into r from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_on_pilot'); end if;
  if not public.is_active_agent_login() or public.fn_user_login_blocked(uid) or public.fn_user_is_suspended(uid) then
    return jsonb_build_object('ok', false, 'reason', 'inactive_account');
  end if;
  v_camps := r.campaigns;
  if (select p.live from public.dialer_pool p where p.id = 1)
     and (r.states_by_owner is not null
          or exists (select 1 from unnest(r.campaigns) c where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST')) then
    v_camps := array['GXPOOL'] || (case when 'GXTEST' = any (r.campaigns) then array['GXTEST'] else '{}'::text[] end);
  end if;
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(v_camps),
    'referral_only', not exists (
      select from public.agents a where a.user_id=uid and galaxy_operations.verified_carrier_contract(a.id,null)
    ), 'phone', case when r.galaxy_phone_live and coalesce(r.phone_ext, '') <> '' and coalesce(r.phone_secret, '') <> ''
                  then jsonb_build_object('ext', r.phone_ext, 'secret', r.phone_secret) end);
end $function$;
create or replace function public.owner_deal_proof(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_days integer := greatest(7, least(coalesce(p_days, 30), 180));
  v jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with r as materialized (select * from galaxy_operations.deal_proof_rows(v_days)),
  per_agent as (
    select r.agent_id, max(r.agent_name) as name, count(*)::int as deals,
           count(*) filter (where r.proof = 'carrier')::int as on_record,
           count(*) filter (where r.proof = 'call')::int as talked,
           count(*) filter (where r.proof = 'none')::int as no_proof,
           count(*) filter (where r.proof = 'waiting')::int as waiting,
           coalesce(sum(r.annual_premium) filter (where r.proof = 'none'), 0) as no_proof_ap,
           coalesce(sum(r.annual_premium), 0) as posted_ap
      from r group by r.agent_id
  )
  select jsonb_build_object(
    'days', v_days,
    'unmatched_dialer_sales', coalesce((select jsonb_agg(to_jsonb(u) order by u.calls desc,u.seat)
      from (
        select l.dialer_user as seat, count(*)::int as calls
        from public.dialer_call_log l
        where l.status='SALE' and l.created_at>=now()-make_interval(days=>v_days)
          and not exists (
            select from public.deals d
            join public.dialer_agent_logins seat on seat.dialer_user=l.dialer_user
            where d.posted_at between l.created_at-interval '1 day' and l.created_at+interval '7 days'
              and lower(coalesce(d.status,'')) not in ('draft','duplicate') and d.duplicate_of_deal_id is null
              and public.consumer_phone10(d.client_phone)=public.consumer_phone10(l.phone)
              and (d.submitted_by_user_id=seat.user_id or exists (
                select from public.pipeline_flip_referrals f join public.agents a on a.id=f.referrer_agent_id
                where f.deal_id=d.id and a.user_id=seat.user_id)))
        group by l.dialer_user
      ) u),'[]'::jsonb),
    'totals', (select jsonb_build_object(
        'deals', count(*), 'on_record', count(*) filter (where r.proof = 'carrier'),
        'talked', count(*) filter (where r.proof = 'call'), 'no_proof', count(*) filter (where r.proof = 'none'),
        'waiting', count(*) filter (where r.proof = 'waiting'),
        'no_proof_ap', coalesce(sum(r.annual_premium) filter (where r.proof = 'none'), 0),
        'posted_ap', coalesce(sum(r.annual_premium), 0)) from r),
    'agents', coalesce((select jsonb_agg(to_jsonb(a) order by a.no_proof_ap desc, a.no_proof desc, a.deals desc, a.name)
                          from per_agent a), '[]'::jsonb),
    'deals', coalesce((select jsonb_agg(jsonb_build_object(
        'deal_id', r.deal_id, 'agent_id', r.agent_id, 'client', r.client, 'carrier', r.carrier,
        'policy_number', r.policy_number, 'posted_on', r.posted_on, 'annual_premium', r.annual_premium,
        'proof', r.proof, 'why', r.why, 'lead_origin', r.lead_origin, 'talk_seconds', r.talk_seconds)
        order by r.posted_on desc, r.annual_premium desc nulls last)
      from r where r.proof in ('none', 'call')), '[]'::jsonb)
  ) into v;
  return v;
end $$;
create or replace function public.pipeline_selling_agents() returns table(agent_id uuid, name text, agent_code text, states text[])
language sql stable security definer set search_path='' as $$
  with posted as materialized (
    select distinct coalesce(m.canonical_agent_id,p.agent_id) as agent_id
    from public.v_production_canonical p left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
    where p.posted_date between (now() at time zone 'America/Phoenix')::date-29 and (now() at time zone 'America/Phoenix')::date
      and p.origin is distinct from 'external_daily_gap'
  )
  select a.id, r.display_name, r.agent_code, galaxy_operations.agent_known_states(a.user_id)
  from public.v_apex_roster r
  join posted p on p.agent_id=r.id join public.agents a on a.id=r.id
  where (exists(select public.pipeline_my_writer_ids()) or (select public.is_sam()))
    and galaxy_operations.verified_carrier_contract(a.id,null)
    and a.user_id is not null and a.user_id<>(select auth.uid())
    and a.status::text='active' and r.license_status::text='licensed'
    and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id)
    and not public.fn_user_is_suspended(a.user_id)
  order by r.display_name,a.id
$$;
commit;
