-- Sam 2026-12-12 (Paul Small): an Ethos policy whose initial premium failed (Not Taken) is a new
-- sale when it is written again under the same number.
--  * submit: the same number is refused only while a live (not Not Taken) post of it exists.
--  * guard_active_book_repost: the earlier producer may post it again; the owner may post it over
--    another producer's hold on the client. Any other producer is still refused.
--  * carrier_book_reconcile: the carrier record links to the live re-post, not the old Not Taken post.
-- Applied live 2026-12-12 10:14 Phoenix (not recorded); rehearsed both directions in a rolled-back run.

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
  poster uuid := (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id);
  rerun boolean := false;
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
  -- Sam 2026-12-12 (Paul Small, Ethos initial premium failed): a number whose every earlier post
  -- ended Not Taken was never placed, so writing it again is a new sale. Its own producer may post
  -- it again, and the owner (apex_is_admin) may post it over another producer's hold on the client.
  -- A live post of the same number still blocks everyone.
  rerun := policy is not null
    and exists(select 1 from public.deals o where public.repost_policy_key(o.policy_number)=policy
               and o.policy_status_standard='Not Taken' and (tg_op<>'UPDATE' or o.id<>old.id))
    and not exists(select 1 from public.deals o where public.repost_policy_key(o.policy_number)=policy
               and o.policy_status_standard is distinct from 'Not Taken' and o.duplicate_of_deal_id is null
               and lower(coalesce(o.status,''))<>'draft' and (tg_op<>'UPDATE' or o.id<>old.id));
  if exists(select 1 from public.policy_repost_holds_for(phone,policy,public.fn_carrier_name_key(full_name),new.client_dob,false) h
            where (tg_op<>'UPDATE' or h.deal_id is distinct from old.id)
              -- Sam 2026-12-10 (Danny could not post Karla Liles, written through Jontay's Ethos portal):
              -- a carrier, feed or lead record held by the split partner the poster named does not block.
              -- The partner's own posted sale still does (that path attaches to it instead).
              and not (split_partner is not null and h.owner_id = split_partner and h.source_name <> 'deals')
              and not (rerun and (public.apex_is_admin() or (h.owner_id = poster and h.policy_key = policy)))
              and (h.owner_id is distinct from poster
                   or (policy is not null and h.policy_key = policy))) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.submit_apex_deal_ledger_impl(p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_user_id uuid := auth.uid();
  v_own_agent_id uuid;
  v_agent_id uuid;
  v_manager_id uuid;
  v_deal_id uuid;
  v_existing public.deals;
  v_correlation_id uuid := gen_random_uuid();
  v_first text := btrim(coalesce(p_payload->>'clientFirstName', ''));
  v_last text := btrim(coalesce(p_payload->>'clientLastName', ''));
  v_phone text := regexp_replace(coalesce(p_payload->>'clientPhone', ''), '[^0-9]', '', 'g');
  v_dob_text text := p_payload->>'clientDob';
  v_carrier_id uuid;
  v_product text := btrim(coalesce(p_payload->>'product', ''));
  v_policy_number text := public.fn_normalize_policy_number(p_payload->>'policyNumber');
  v_application_date date;
  v_effective_date date;
  v_premium_mode text := lower(btrim(coalesce(p_payload->>'premiumMode', '')));
  v_modal numeric;
  v_paid numeric;
  v_alp numeric;
  v_face numeric;
  v_factor numeric;
  v_status text;
  v_needs_review boolean := coalesce((p_payload->>'calculationNeedsReview')::boolean, false);
  v_actor_role text;
  v_draft_id uuid;
  v_attachment_count integer;
  v_payment_method text := nullif(btrim(coalesce(p_payload->>'paymentMethod', '')), '');
  v_draft_day_text text := nullif(btrim(coalesce(p_payload->>'draftDay', '')), '');
  v_draft_day smallint;
  v_policy_status text := nullif(btrim(coalesce(p_payload->>'policyStatus', '')), '');
  v_beneficiaries jsonb := coalesce(p_payload->'beneficiaries', '[]'::jsonb);
  v_benef jsonb;
  v_benef_rows integer := 0;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_idempotency_key is null then
    raise exception 'Idempotency key is required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':' || p_idempotency_key::text, 0));
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Deal payload must be an object' using errcode = '22023';
  end if;
  if octet_length(p_payload::text) > 100000 then
    raise exception 'Deal payload is too large' using errcode = '22023';
  end if;

  select * into v_existing
  from public.deals d
  where d.submitted_by_user_id = v_user_id
    and d.idempotency_key = p_idempotency_key
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'dealId', v_existing.id,
      'status', v_existing.status,
      'correlationId', v_existing.correlation_id
    );
  end if;

  select a.id into v_own_agent_id
  from public.agents a
  where a.user_id = v_user_id
  order by a.created_at
  limit 1;

  v_agent_id := coalesce(p_agent_id, v_own_agent_id);
  if v_agent_id is null then
    raise exception 'No agent record is linked to this account' using errcode = '22023';
  end if;

  if v_agent_id is distinct from v_own_agent_id then
    if not public.apex_is_admin()
       and not (
         public.apex_has_any_role(array['manager'])
         and public.apex_can_read_agent(v_agent_id)
       ) then
      raise exception 'Writing-agent override is not permitted' using errcode = '42501';
    end if;
  end if;

  select a.manager_id into v_manager_id
  from public.agents a where a.id = v_agent_id;
  if not found then
    raise exception 'Writing agent does not exist' using errcode = '22023';
  end if;

  if v_first = '' or length(v_first) > 100 or v_first ~ '[[:cntrl:]]' then
    raise exception 'Client first name is required and must be valid' using errcode = '22023';
  end if;
  if v_last = '' or length(v_last) > 100 or v_last ~ '[[:cntrl:]]' then
    raise exception 'Client last name is required and must be valid' using errcode = '22023';
  end if;
  if length(v_phone) < 10 or length(v_phone) > 15 then
    raise exception 'Client phone must contain 10 to 15 digits' using errcode = '22023';
  end if;
  if v_dob_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Client date of birth must be YYYY-MM-DD' using errcode = '22023';
  end if;
  if v_dob_text::date >= current_date then
    raise exception 'Client date of birth must be in the past' using errcode = '22023';
  end if;

  begin
    v_carrier_id := (p_payload->>'carrierId')::uuid;
  exception when others then
    raise exception 'A valid carrier is required' using errcode = '22023';
  end;
  if not exists (select 1 from public.carriers c where c.id = v_carrier_id and coalesce(c.is_active, true)) then
    raise exception 'Selected carrier is not active' using errcode = '22023';
  end if;
  if v_product = '' or length(v_product) > 160 or v_product ~ '[[:cntrl:]]' then
    raise exception 'Product is required and must be valid' using errcode = '22023';
  end if;
  if length(coalesce(p_payload->>'leadSource', '')) > 160
     or length(coalesce(p_payload->>'communityCaption', '')) > 240
     or length(coalesce(p_payload->>'notes', '')) > 5000 then
    raise exception 'Lead source, caption, or notes exceed the allowed length' using errcode = '22023';
  end if;
  -- Paste artifacts (tab, newline, non-breaking and zero-width spaces) are
  -- normalized away above, not rejected: a trailing tab from a carrier portal
  -- copy used to fail here with a message the agent could not act on, and the
  -- deal was simply never posted. Only the two genuinely unusable cases are
  -- refused, and each says which one it is.
  if length(v_policy_number) > 160 then
    raise exception 'That application or policy number is % characters; the limit is 160', length(v_policy_number) using errcode = '22023';
  end if;
  -- Sam 2026-12-12 (Paul Small): a number whose earlier posts all ended Not Taken (premium
  -- failed, never placed) is a new sale when it is written again. Who may repost it is
  -- guard_active_book_repost's call; a live post of the number is still refused here.
  if v_policy_number <> '' and exists (
    select 1 from public.deals d
    where lower(btrim(d.policy_number)) = lower(v_policy_number)
      and d.policy_status_standard is distinct from 'Not Taken'
  ) then
    raise exception 'A deal with this application or policy number already exists' using errcode = '23505';
  end if;

  begin
    v_application_date := (p_payload->>'applicationDate')::date;
    v_effective_date := nullif(p_payload->>'effectiveDate', '')::date;
  exception when others then
    raise exception 'Application and effective dates must be valid dates' using errcode = '22023';
  end;
  if v_application_date is null then
    raise exception 'Application date is required' using errcode = '22023';
  end if;
  if v_application_date > current_date then
    raise exception 'Application date cannot be in the future' using errcode = '22023';
  end if;
  if p_payload ? 'policyNumberPending' and
      (jsonb_typeof(p_payload->'policyNumberPending') <> 'boolean'
       or (p_payload->'policyNumberPending' = 'true'::jsonb) <> (v_policy_number = '')) then
    raise exception 'Enter the carrier number or select Pending policy number.' using errcode = '22023';
  end if;
  if v_policy_number = '' and v_application_date < (now() at time zone 'America/Phoenix')::date - 30
     and p_payload->'policyNumberPending' is distinct from 'true'::jsonb then
    raise exception 'An application or policy number is required more than 30 days after the sale date' using errcode = '22023';
  end if;

  if v_premium_mode not in ('annual', 'semiannual', 'quarterly', 'monthly', 'single_pay', 'other') then
    raise exception 'Premium mode is invalid' using errcode = '22023';
  end if;
  begin
    v_modal := (p_payload->>'modalPremium')::numeric;
    v_paid := nullif(p_payload->>'annualizedPaidPremium', '')::numeric;
    v_alp := nullif(p_payload->>'annualizedCommissionablePremium', '')::numeric;
    v_face := (p_payload->>'faceAmount')::numeric;
  exception when others then
    raise exception 'Premium and face amount must be valid numbers' using errcode = '22023';
  end;
  if v_modal is null or v_modal <= 0 then
    raise exception 'Modal premium must be greater than zero' using errcode = '22023';
  end if;
  if v_face is null or v_face <= 0 then
    raise exception 'Face amount must be greater than zero' using errcode = '22023';
  end if;
  if v_modal > 1000000000 or coalesce(v_paid, 0) > 1000000000
     or coalesce(v_alp, 0) > 1000000000 or v_face > 1000000000 then
    raise exception 'Premium or face amount exceeds the supported limit' using errcode = '22023';
  end if;

  v_factor := case v_premium_mode
    when 'annual' then 1
    when 'semiannual' then 2
    when 'quarterly' then 4
    when 'monthly' then 12
    when 'single_pay' then 1
    else null
  end;
  if v_paid is null and v_factor is not null then
    v_paid := round(v_modal * v_factor, 2);
  end if;
  if v_paid is null or v_paid <= 0 then
    raise exception 'Annualized paid premium is required' using errcode = '22023';
  end if;
  if v_alp is null and v_premium_mode in ('annual', 'semiannual', 'quarterly', 'monthly') then
    v_alp := v_paid;
  end if;
  if v_alp is null or v_alp <= 0 then
    raise exception 'Annualized commissionable premium is required for this product' using errcode = '22023';
  end if;

  -- Post-a-Deal parity fields. Each one below is written to a real column, so a
  -- control on the form can never look answered while the answer is discarded.
  if v_payment_method is not null and v_payment_method not in (
    'bank_draft', 'credit_card', 'debit_card', 'direct_express', 'check', 'social_security'
  ) then
    raise exception 'Payment method is invalid' using errcode = '22023';
  end if;

  if v_draft_day_text is not null then
    if v_draft_day_text !~ '^[0-9]{1,2}$' then
      raise exception 'Draft day must be a day number' using errcode = '22023';
    end if;
    v_draft_day := v_draft_day_text::smallint;
    if v_draft_day < 1 or v_draft_day > 28 then
      raise exception 'Draft day must be between 1 and 28' using errcode = '22023';
    end if;
  end if;

  if v_policy_status is null then
    v_policy_status := 'Issued, Not Paid';
  end if;
  if v_policy_status not in (
    'Issued, Not Paid', 'Active', 'In Review', 'Pending', 'Approved',
    'Lapse Pending', 'Lapsed', 'Cancelled', 'Withdrawn', 'Not Taken',
    'Postponed', 'Declined'
  ) then
    raise exception 'Policy status is invalid' using errcode = '22023';
  end if;

  if jsonb_typeof(v_beneficiaries) <> 'array' then
    raise exception 'Beneficiaries must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(v_beneficiaries) > 10 then
    raise exception 'A deal supports at most 10 beneficiaries' using errcode = '22023';
  end if;
  for v_benef in select * from jsonb_array_elements(v_beneficiaries) loop
    if btrim(coalesce(v_benef->>'firstName', '')) = ''
       or btrim(coalesce(v_benef->>'lastName', '')) = '' then
      raise exception 'Every beneficiary needs a first and last name' using errcode = '22023';
    end if;
    if length(coalesce(v_benef->>'firstName', '')) > 100
       or length(coalesce(v_benef->>'lastName', '')) > 100
       or length(coalesce(v_benef->>'relationship', '')) > 60 then
      raise exception 'Beneficiary details exceed the allowed length' using errcode = '22023';
    end if;
    if v_benef ? 'allocationPct' and nullif(btrim(coalesce(v_benef->>'allocationPct','')), '') is not null then
      begin
        if (v_benef->>'allocationPct')::numeric < 0 or (v_benef->>'allocationPct')::numeric > 100 then
          raise exception 'Beneficiary allocation must be between 0 and 100' using errcode = '22023';
        end if;
      exception when invalid_text_representation then
        raise exception 'Beneficiary allocation must be a number' using errcode = '22023';
      end;
    end if;
  end loop;

  select dd.id into v_draft_id
  from public.deal_drafts dd
  where dd.owner_user_id = v_user_id
    and dd.idempotency_key = p_idempotency_key
    and dd.status = 'draft';
  if v_draft_id is null then
    raise exception 'Save the deal draft before submitting' using errcode = '22023';
  end if;
  select count(*)::integer into v_attachment_count
  from public.deal_attachments da
  where da.draft_id = v_draft_id
    and da.owner_user_id = v_user_id
    and da.scan_status <> 'quarantined';
  -- 2026-08-19 (Sam, exact Agent Cloud Post-a-Deal): evidence is OPTIONAL.
  -- Agent Cloud posts a deal with no attachment; a deal WITH attachments still
  -- flows through the scan/needs_review logic below. The count above is kept
  -- only to drive that. A deal never blocks on a missing file now.
  v_needs_review := v_needs_review
    or v_premium_mode in ('single_pay', 'other')
    or exists (
      select 1 from public.deal_attachments da
      where da.draft_id = v_draft_id and da.scan_status <> 'clean'
    );
  v_status := case when v_needs_review then 'needs_review' else 'submitted' end;

  select string_agg(ur.role::text, ',' order by ur.role::text)
    into v_actor_role
  from public.user_roles ur where ur.user_id = v_user_id;

  -- Insert as a non-fresh draft so the legacy insert-only broadcast/autopush
  -- triggers cannot send client data or external writes. The same transaction
  -- immediately promotes the row and enqueues redacted durable events.
  insert into public.deals(
    agent_id, manager_id, carrier_id, client_first_name, client_last_name,
    client_phone, client_dob, product_sold, policy_number, monthly_premium,
    annual_premium, face_amount, effective_date, notes, status, source,
    pipeline_stage, posted_at, idempotency_key, submitted_by_user_id,
    premium_mode, modal_premium, annualized_paid_premium,
    annualized_commissionable_premium, calculation_basis, application_date,
    lead_source, community_caption, version, correlation_id,
    payment_method, draft_day, policy_status_standard
  ) values (
    v_agent_id, v_manager_id, v_carrier_id, v_first, v_last,
    v_phone, v_dob_text::date, v_product, v_policy_number, round(v_paid / 12, 2),
    v_paid, v_face, coalesce(v_effective_date, v_application_date),
    nullif(btrim(p_payload->>'notes'), ''), 'draft', 'agent_link',
    'submitted', '2000-01-01 00:00:00+00'::timestamptz, p_idempotency_key, v_user_id,
    v_premium_mode, v_modal, v_paid, v_alp,
    jsonb_build_object(
      'formulaVersion', 1,
      'factor', v_factor,
      'paidPremiumSource', case when p_payload ? 'annualizedPaidPremium' then 'agent_entered' else 'system_calculated' end,
      'commissionablePremiumSource', case when p_payload ? 'annualizedCommissionablePremium' then 'agent_entered' else 'system_calculated' end,
      'requiresReview', v_needs_review
    ),
    v_application_date, nullif(btrim(p_payload->>'leadSource'), ''),
    nullif(btrim(p_payload->>'communityCaption'), ''), 1, v_correlation_id,
    v_payment_method, v_draft_day, v_policy_status
  )
  returning id into v_deal_id;

  update public.deals
  set status = v_status,
      source = 'apex_native',
      submitted_at = now(),
      posted_at = now(),
      pipeline_stage = 'submitted',
      updated_at = now()
  where id = v_deal_id;

  insert into public.deal_beneficiaries(
    deal_id, position, first_name, last_name, relationship, allocation_pct
  )
  select
    v_deal_id,
    (ord - 1)::smallint,
    btrim(elem->>'firstName'),
    btrim(elem->>'lastName'),
    nullif(btrim(coalesce(elem->>'relationship', '')), ''),
    nullif(btrim(coalesce(elem->>'allocationPct', '')), '')::numeric
  from jsonb_array_elements(v_beneficiaries) with ordinality AS t(elem, ord);
  get diagnostics v_benef_rows = row_count;

  insert into public.deal_status_history(
    deal_id, from_status, to_status, reason, actor_id, actor_role,
    correlation_id, deal_version
  ) values (
    v_deal_id, 'draft', v_status, 'Native APEX deal submitted', v_user_id,
    v_actor_role, v_correlation_id, 1
  );

  insert into public.outbox_events(
    aggregate_type, aggregate_id, event_type, destination, payload,
    idempotency_key, correlation_id
  ) values (
    'deal', v_deal_id, 'deal.submitted', 'review',
    jsonb_build_object(
      'dealId', v_deal_id,
      'agentId', v_agent_id,
      'managerId', v_manager_id,
      'carrierId', v_carrier_id,
      'productCategory', v_product,
      'status', v_status
    ),
    'deal.submitted:' || v_deal_id::text || ':review', v_correlation_id
  );

  insert into public.audit_log(
    action, actor_role, actor_user_id, after_data, entity_id, entity_type,
    request_id
  ) values (
    'deal.submitted', v_actor_role, v_user_id,
    jsonb_build_object(
      'status', v_status,
      'agent_id', v_agent_id,
      'carrier_id', v_carrier_id,
      'annualized_paid_premium', v_paid,
      'annualized_commissionable_premium', v_alp,
      'correlation_id', v_correlation_id
    ),
    v_deal_id::text, 'deal', p_idempotency_key::text
  );

  update public.deal_drafts
  set status = 'submitted', deal_id = v_deal_id, updated_at = now()
  where owner_user_id = v_user_id and idempotency_key = p_idempotency_key;

  update public.deal_attachments
  set deal_id = v_deal_id
  where draft_id = v_draft_id and owner_user_id = v_user_id;

  insert into public.outbox_events(
    aggregate_type, aggregate_id, event_type, destination, payload,
    idempotency_key, correlation_id
  )
  select 'attachment', da.id, 'attachment.scan_requested', 'file_scan',
    jsonb_build_object('attachmentId', da.id, 'dealId', v_deal_id),
    'attachment.scan_requested:' || da.id::text,
    v_correlation_id
  from public.deal_attachments da
  where da.deal_id = v_deal_id and da.scan_status = 'pending'
  on conflict (idempotency_key) do nothing;

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'dealId', v_deal_id,
    'status', v_status,
    'downstreamState', 'queued',
    'correlationId', v_correlation_id,
    'policyStatus', v_policy_status,
    'beneficiaries', v_benef_rows
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.carrier_book_reconcile(p_refresh boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_agent uuid; v_how text; n_ins int := 0; n_dup int := 0;
        n_client int := 0; n_numbers int := 0; n_outside int := 0;
begin
  -- 1. agents
  for r in select carrier, policy_key, agent_npn, agent_name from public.carrier_book_policies loop
    select x.agent_id, x.how into v_agent, v_how from public.fn_carrier_resolve_agent(r.agent_npn, r.agent_name) x;
    update public.carrier_book_policies set agent_id = v_agent, agent_match = v_how
     where carrier = r.carrier and policy_key = r.policy_key
       and (agent_id is distinct from v_agent or agent_match is distinct from v_how);
  end loop;
  for r in select carrier, source, ref_id, agent_npn, agent_name, agent_id from public.carrier_book_chargebacks loop
    select x.agent_id into v_agent from public.fn_carrier_resolve_agent(r.agent_npn, r.agent_name) x;
    if v_agent is distinct from r.agent_id then
      update public.carrier_book_chargebacks set agent_id = v_agent
       where carrier = r.carrier and source = r.source and ref_id = r.ref_id;
    end if;
  end loop;

  -- 2. site matches (reset, then policy number, then client + agent within 45d)
  update public.carrier_book_policies set site_deal_id = null, site_match = null
   where site_match is not null or site_deal_id is not null;

  update public.carrier_book_policies p set site_deal_id = d.id, site_match = 'policy_number'
    from (select distinct on (public.fn_carrier_pn_key(policy_number)) id, public.fn_carrier_pn_key(policy_number) k
            from public.deals
           where public.fn_carrier_pn_key(policy_number) is not null and length(public.fn_carrier_pn_key(policy_number)) >= 5
           -- A number posted again after it ended Not Taken links to the live re-post (Sam 2026-12-12).
           order by public.fn_carrier_pn_key(policy_number), (policy_status_standard is distinct from 'Not Taken') desc,
                    (source::text = 'apex_native') desc, created_at) d
   where d.k = public.fn_carrier_pn_key(p.policy_number);

  update public.carrier_book_policies p set site_deal_id = d.id, site_match = 'client_agent'
    from public.deals d join public.agents a on a.id = d.agent_id
   where p.site_match is null and p.agent_id is not null
     and coalesce(a.canonical_agent_id, a.id) = p.agent_id
     and public.fn_carrier_name_key(p.client_name) is not null
     and public.fn_carrier_name_key(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')) = public.fn_carrier_name_key(p.client_name)
     and abs(coalesce(p.sold_on, p.effective_on) - (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date) <= 45
     and not exists (select 1 from public.carrier_book_policies q where q.site_deal_id = d.id);

  if to_regprocedure('public.carrier_book_match_client_only()') is not null then
    perform public.carrier_book_match_client_only();
  end if;

  -- Ethos lists the insured as "First L", so the full-name rungs above almost never fire for it.
  n_client := public.carrier_book_match_client_data();

  update public.carrier_book_policies p set site_match = 'agentlink'
   where p.site_match is null and exists (select 1 from public.agentlink_book b
         where public.fn_carrier_pn_key(b.policy_number) = public.fn_carrier_pn_key(p.policy_number));
  update public.carrier_book_policies p set site_match = 'external'
   where p.site_match is null and exists (select 1 from public.production_external_deals e
         where e.source not like 'carrier\_%' and public.fn_carrier_pn_key(e.policy_number) = public.fn_carrier_pn_key(p.policy_number));

  -- 3. production rows for carrier policies the site never recorded
  insert into public.production_external_deals
    (source, external_ref, agency_name, agent_id, agent_name, carrier, product, policy_number,
     monthly_premium, annual_premium, face_amount, occurred_at, posted_date, status, metadata)
  select 'carrier_' || lower(p.carrier), p.carrier || ':' || p.policy_key, 'Apex Financial',
         p.agent_id, coalesce(a.display_name, p.agent_name, 'Agent'),
         case when p.carrier = 'Chubb' then 'Combined' else p.carrier end,
         p.product, p.policy_number, p.monthly_premium, p.annual_premium, p.face_amount,
         (p.sold_on::timestamp + interval '12 hours') at time zone 'America/Phoenix', p.sold_on,
         case p.status_bucket when 'pending' then 'submitted' when 'lapsed' then 'issued_lapsed'
                              when 'claim' then 'active' else p.status_bucket end,
         jsonb_build_object('carrier_book', true, 'status_raw', p.status_raw, 'sold_on_basis', p.sold_on_basis)
    from public.carrier_book_policies p join public.agents a on a.id = p.agent_id
   where p.site_match is null and p.agent_id is not null and coalesce(p.annual_premium,0) > 0
     and p.sold_on is not null and public.fn_carrier_bucket_written(p.status_bucket)
  on conflict (source, external_ref) do update set
     agent_id = excluded.agent_id, agent_name = excluded.agent_name, product = excluded.product,
     monthly_premium = excluded.monthly_premium, annual_premium = excluded.annual_premium,
     face_amount = excluded.face_amount, status = excluded.status, metadata = excluded.metadata,
     updated_at = now()
   where production_external_deals.status is distinct from excluded.status
      or production_external_deals.annual_premium is distinct from excluded.annual_premium
      or production_external_deals.agent_id is distinct from excluded.agent_id;
  get diagnostics n_ins = row_count;

  -- rows that the site now has, or the carrier says never placed, stop counting
  update public.production_external_deals e
     set status = case when p.site_match is not null then 'duplicate'
                       when p.status_bucket in ('not_taken','abandoned','started','quote') then 'not_taken'
                       when p.status_bucket = 'declined' then 'declined'
                       else 'withdrawn' end,
         updated_at = now()
    from public.carrier_book_policies p
   where e.source = 'carrier_' || lower(p.carrier) and e.external_ref = p.carrier || ':' || p.policy_key
     and (p.site_match is not null or not public.fn_carrier_bucket_written(p.status_bucket) or p.agent_id is null)
     and e.status not in ('duplicate','not_taken','declined','withdrawn');
  get diagnostics n_dup = row_count;

  -- An outside-book row (an old Ayro or Discord post) whose policy number a site deal already
  -- carries is the same sale. The site deal is the record; the outside row stops counting.
  update public.production_external_deals e
     set status = 'duplicate', updated_at = now(),
         metadata = coalesce(e.metadata, '{}'::jsonb)
                    || jsonb_build_object('merged_into_deal', m.deal_id, 'status_before_merge', e.status)
    from (select distinct on (e2.source, e2.external_ref) e2.source, e2.external_ref, d.id as deal_id
            from public.production_external_deals e2
            join public.deals d
              on public.fn_carrier_pn_key(d.policy_number) = public.fn_carrier_pn_key(e2.policy_number)
           where e2.source not like 'carrier\_%'
             and length(coalesce(public.fn_carrier_pn_key(e2.policy_number), '')) >= 5
             and lower(coalesce(e2.status, '')) not in ('duplicate','lapsed','cancelled','charged_back','withdrawn','not_taken','declined')
             and d.source::text = 'apex_native' and d.duplicate_of_deal_id is null
             and lower(coalesce(d.status, '')) not in ('draft', 'duplicate')
             and (e2.annual_premium is null or d.annual_premium is null
                  or abs(e2.annual_premium - d.annual_premium) <= greatest(25, d.annual_premium * 0.05))
           order by e2.source, e2.external_ref, d.created_at) m
   where e.source = m.source and e.external_ref = m.external_ref;
  get diagnostics n_outside = row_count;

  -- The carrier's number goes onto a deal matched by client details (blank or mistyped on the post).
  n_numbers := public.carrier_book_apply_client_matches();

  if p_refresh then perform public.refresh_production_truth(false); end if;
  return jsonb_build_object('production_upserts', n_ins, 'production_retired', n_dup,
                            'client_matches', n_client, 'numbers_merged', n_numbers,
                            'outside_duplicates', n_outside);
end $function$;
