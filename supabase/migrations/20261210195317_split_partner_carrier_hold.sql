-- A carrier record held by the split partner the poster named no longer blocks the post.
-- Sam 2026-12-10, Danny (Danon Turner) could not post Karla Liles TA4710834819: he closed her through
-- Jontay's Ethos portal, the Ethos feed already listed the policy under Jontay, and the repost guard
-- refused Danny even though he named Jontay as his split partner.
-- Live definitions copied from production (md5 checked), changes marked "Sam 2026-12-10".
-- Still refused: anyone else's hold, the partner's own posted sale, the same policy twice.
CREATE OR REPLACE FUNCTION public.guard_active_book_repost()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  phone text := public.consumer_phone10(new.client_phone);
  policy text := public.repost_policy_key(new.policy_number);
  full_name text := concat_ws(' ',new.client_first_name,new.client_last_name);
  birth_key text := case when new.client_dob is not null and nullif(btrim(new.client_first_name),'') is not null
                         and nullif(btrim(new.client_last_name),'') is not null
                         then public.fn_carrier_name_key(full_name)||':'||new.client_dob::text end;
  lock_key text;
  -- Set only by submit_apex_deal for this one insert, after it validated the named split partner.
  split_partner uuid := nullif(current_setting('galaxy.split_partner_hold', true),'')::uuid;
begin
  -- The external feed's own durable ID authenticates a mirror insert at this
  -- layer. Normal website sales must pass the guard even if a source is omitted.
  if new.source='agent_link' and new.external_deal_id is not null and auth.uid() is null then return new; end if;
  if lower(coalesce(new.status,''))='draft' then return new; end if;
  if tg_op='UPDATE' and lower(coalesce(old.status,''))<>'draft' then
    -- Correcting or completing an existing deal does not repost it. A number
    -- already protected for a different producer cannot be attached to it.
    if policy is not null and policy is distinct from public.repost_policy_key(old.policy_number) then
      perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:policy:'||policy,0));
      if exists(select 1 from public.policy_repost_holds_for(null,policy,null,null,false) h
        where h.deal_id is distinct from old.id and h.owner_id is distinct from
          (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id)) then
        raise exception 'This policy number is protected for another active agent.' using errcode='P0001';
      end if;
    end if;
    return new;
  end if;
  if public.fn_normalize_policy_number(new.policy_number)<>'' and policy is null then
    raise exception 'Enter the carrier-issued number or select Pending policy number.' using errcode='22023';
  end if;
  if public.fn_normalize_policy_number(new.policy_number)='' and
     (phone is null or nullif(btrim(new.client_first_name),'') is null or nullif(btrim(new.client_last_name),'') is null) then
    raise exception 'A pending application needs the client''s full name and a valid phone for follow-up.' using errcode='22023';
  end if;
  -- Same phone, number, or insured must serialize even across carriers and writers.
  for lock_key in select distinct k from unnest(array['phone:'||phone,'policy:'||policy,'insured:'||birth_key]) t(k)
                  where k is not null order by k loop
    perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:'||lock_key,0));
  end loop;
  -- Sam 2026-12-09 (JT could not post a second policy for his own client): a hold only blocks a
  -- DIFFERENT producer. The same producer may post another policy for a client they already hold;
  -- the same policy number twice is still refused.
  if exists(select 1 from public.policy_repost_holds_for(phone,policy,public.fn_carrier_name_key(full_name),new.client_dob,false) h
            where (tg_op<>'UPDATE' or h.deal_id is distinct from old.id)
              -- Sam 2026-12-10 (Danny could not post Karla Liles, written through Jontay's Ethos portal):
              -- a carrier, feed or lead record held by the split partner the poster named does not block.
              -- The partner's own posted sale still does (that path attaches to it instead).
              and not (split_partner is not null and h.owner_id = split_partner and h.source_name <> 'deals')
              and (h.owner_id is distinct from (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id)
                   or (policy is not null and h.policy_key = policy))) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $function$;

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
  if v_agent is null or (v_agent is distinct from v_own and not public.apex_is_admin()
     and not (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(v_agent))) then
    raise exception 'Deal agent selection is outside your posting scope' using errcode = '42501';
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
    perform set_config('galaxy.split_partner_hold', v_partner::text, true);
  end if;
  v_receipt := public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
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
