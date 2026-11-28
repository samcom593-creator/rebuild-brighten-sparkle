-- The posted review is the follow-up. The writing agent's eligible manager owns
-- it, with routing to a full-access administrator when the manager lacks book access.
alter table public.deal_coverage_reviews
  add column if not exists resolution text check (char_length(btrim(resolution)) between 20 and 2000),
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references auth.users(id) on delete restrict;

comment on table public.deal_coverage_reviews is
  'Possible repeat coverage. Submitted deals post immediately. A submitted review is an assigned follow-up until its resolution is recorded.';

create or replace function public.resolve_deal_coverage_followup(
  p_review_id uuid, p_expected_version integer, p_resolution text
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_review public.deal_coverage_reviews;
  v_resolution text := btrim(p_resolution);
begin
  if auth.uid() is null or not public.api_is_full_reader()
     or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid()) then
    raise exception 'An eligible coverage reviewer is required' using errcode = '42501';
  end if;
  if v_resolution is null or char_length(v_resolution) not between 20 and 2000 then
    raise exception 'Record a resolution between 20 and 2,000 characters' using errcode = '22023';
  end if;

  select * into v_review from public.deal_coverage_reviews where id = p_review_id for update;
  if not found or not public.deal_coverage_can_decide(v_review.agent_id, v_review.manager_agent_id, v_review.matched_deal_ids)
     or (public.deal_coverage_requires_admin(v_review.manager_agent_id, v_review.matched_deal_ids) and not public.apex_is_admin()) then
    raise exception 'This follow-up is outside your review scope' using errcode = '42501';
  end if;
  if v_review.status <> 'submitted' or v_review.resolved_at is not null
     or v_review.version is distinct from p_expected_version then
    raise exception 'This follow-up changed. Refresh before resolving it' using errcode = '40001';
  end if;

  update public.deal_coverage_reviews
     set resolution = v_resolution, resolved_at = now(), resolved_by = auth.uid(),
         version = version + 1, updated_at = now()
   where id = p_review_id returning * into v_review;
  return jsonb_build_object('ok',true,'reviewId',v_review.id,'version',v_review.version,'resolvedAt',v_review.resolved_at);
end;
$$;

revoke all on function public.resolve_deal_coverage_followup(uuid,integer,text) from public,anon;
grant execute on function public.resolve_deal_coverage_followup(uuid,integer,text) to authenticated;

create or replace function public.deal_coverage_review_queue()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if auth.uid() is null or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid()) then raise exception 'An eligible authenticated account is required' using errcode='42501'; end if;
  with visible as (
    select r.*,d.payload,d.status as draft_status,a.display_name as agent_name,m.display_name as manager_name,c.name as carrier_name,
      public.deal_coverage_payload_hash(d.payload,r.agent_id)=r.payload_hash and d.status='draft' as payload_current,
      (r.owner_user_id=auth.uid() or public.api_is_full_reader()) as can_read_draft,
      public.deal_coverage_can_decide(r.agent_id,r.manager_agent_id,r.matched_deal_ids) as decision_access,
      public.deal_coverage_requires_admin(r.manager_agent_id,r.matched_deal_ids) as requires_admin
    from public.deal_coverage_reviews r join public.deal_drafts d on d.id=r.draft_id
    join public.agents a on a.id=r.agent_id left join public.agents m on m.id=r.manager_agent_id
    left join public.carriers c on c.id::text=d.payload->>'carrierId'
    where (r.owner_user_id=auth.uid() or public.deal_coverage_manager_access(r.agent_id,r.manager_agent_id))
    order by case when r.status in ('pending','approved') or (r.status='submitted' and r.resolved_at is null) then 0 else 1 end,
      r.created_at desc,r.id limit 101
  ), page as (select * from visible limit 100)
  select jsonb_build_object('viewer_user_id',auth.uid(),'as_of',now(),'has_more',(select count(*)>100 from visible),
    'reviews',coalesce(jsonb_agg(jsonb_build_object(
      'id',r.id,'draft_id',r.draft_id,'owner_user_id',r.owner_user_id,'idempotency_key',r.idempotency_key,
      'agent_id',r.agent_id,'agent_name',r.agent_name,'manager_name',r.manager_name,'status',r.status,'version',r.version,
      'client_name',case when r.can_read_draft then btrim(coalesce(r.payload->>'clientFirstName','') || ' ' || coalesce(r.payload->>'clientLastName','')) else 'Client details restricted' end,
      'carrier_name',case when r.can_read_draft then r.carrier_name end,'product',case when r.can_read_draft then nullif(r.payload->>'product','') end,
      'policy_number',case when r.can_read_draft then nullif(r.payload->>'policyNumber','') end,
      'application_date',case when r.can_read_draft then nullif(r.payload->>'applicationDate','') end,
      'annual_premium',case when r.can_read_draft and r.payload->>'annualizedPaidPremium' ~ '^[0-9]+([.][0-9]+)?$' then (r.payload->>'annualizedPaidPremium')::numeric else null end,
      'match_count',cardinality(r.matched_deal_ids),'match_signals',to_jsonb(r.match_signals),
      'created_at',r.created_at,'updated_at',r.updated_at,'reviewed_at',r.reviewed_at,'decision_reason',case when r.can_read_draft and r.decision_reason <> 'auto_posted:no_queue' then r.decision_reason end,
      'can_resolve',r.status='submitted' and r.resolved_at is null and r.decision_access
        and (not r.requires_admin or public.apex_is_admin()),
      'resolved_at',r.resolved_at,
      'resolution',case when r.can_read_draft then r.resolution end,
      'payload_current',r.payload_current,'can_decide',r.decision_access and r.payload_current and r.status='pending',
      'can_resume',r.owner_user_id=auth.uid() and r.status='approved' and r.payload_current,
      'requires_admin',r.requires_admin,
      'deal_id',r.deal_id,
      'matched_policies',(select coalesce(jsonb_agg(jsonb_build_object('deal_id',d.id,'policy_number',d.policy_number,
        'client_name',btrim(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')),
        'carrier_name',c.name,'product',d.product_sold,'status',d.status,'agent_name',a.display_name) order by d.id),'[]'::jsonb)
        from public.deals d left join public.carriers c on c.id=d.carrier_id left join public.agents a on a.id=d.agent_id
        where d.id=any(r.matched_deal_ids) and (public.api_is_full_reader() or exists(select 1 from public.agents own where own.id=d.agent_id and own.user_id=auth.uid())))
    ) order by case when r.status in ('pending','approved') or (r.status='submitted' and r.resolved_at is null) then 0 else 1 end,
      r.created_at desc,r.id),'[]'::jsonb)) into v_result from page r;
  return v_result;
end;
$$;

create or replace function public.submit_apex_deal(p_idempotency_key uuid, p_payload jsonb, p_agent_id uuid default null::uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_user uuid := auth.uid();
  v_own uuid;
  v_agent uuid;
  v_manager uuid;
  v_carrier uuid;
  v_dob date;
  v_name text;
  v_phone text;
  v_hash text;
  v_evidence jsonb;
  v_matches uuid[];
  v_signals text[];
  v_draft public.deal_drafts;
  v_review public.deal_coverage_reviews;
  v_result jsonb;
  v_policy text;
  v_npn text;
begin
  if v_user is null or public.fn_user_login_blocked(v_user) or public.fn_user_is_suspended(v_user) then
    raise exception 'An eligible authenticated account is required' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 100000 then
    raise exception 'A valid bounded deal payload and retry key are required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_idempotency_key::text, 0));
  select a.id into v_own from public.agents a where a.user_id = v_user order by a.created_at limit 1;
  v_agent := coalesce(p_agent_id, v_own);
  if v_agent is null then
    raise exception 'No agent record is linked to this account' using errcode = '22023';
  end if;
  if v_agent is distinct from v_own and not public.apex_is_admin()
     and not (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(v_agent)) then
    raise exception 'Writing-agent override is not permitted' using errcode = '42501';
  end if;
  select a.manager_id, nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '')
    into v_manager, v_npn
    from public.agents a where a.id = v_agent;
  if not found then
    raise exception 'Writing agent does not exist' using errcode = '22023';
  end if;
  -- Existing receipts are still receipts, even if the book gained new coverage.
  if exists (select 1 from public.deals d where d.submitted_by_user_id = v_user and d.idempotency_key = p_idempotency_key) then
    v_result := public.submit_apex_deal_before_coverage_review(p_idempotency_key, p_payload, p_agent_id);
    select * into v_review from public.deal_coverage_reviews
     where owner_user_id = v_user and idempotency_key = p_idempotency_key
       and status = 'submitted' and deal_id::text = v_result->>'dealId';
    return v_result || jsonb_build_object('coverageMatches', coalesce(cardinality(v_review.matched_deal_ids),0));
  end if;
  begin
    v_carrier := (p_payload->>'carrierId')::uuid;
    v_dob := (p_payload->>'clientDob')::date;
  exception when others then
    raise exception 'A valid carrier and client date of birth are required' using errcode = '22023';
  end;
  v_name := public.deal_coverage_name(p_payload->>'clientFirstName', p_payload->>'clientLastName');
  v_phone := public.deal_coverage_phone(p_payload->>'clientPhone');
  if v_carrier is null or v_dob is null or v_dob >= current_date or v_name = ''
     or nullif(btrim(p_payload->>'clientFirstName'), '') is null or nullif(btrim(p_payload->>'clientLastName'), '') is null
     or length(v_phone) < 10 or length(v_phone) > 15 then
    raise exception 'Complete the insured name, valid date of birth, phone and carrier before submitting' using errcode = '22023';
  end if;
  if not exists (select 1 from public.carriers where id = v_carrier and coalesce(is_active, true)) then
    raise exception 'Selected carrier is not active' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('deal-coverage:' || v_carrier::text || ':' || v_dob::text, 0));
  v_policy := public.fn_normalize_policy_number(p_payload->>'policyNumber');
  if v_policy <> '' and v_npn is not null and exists (
       select 1 from public.deals d
        where d.carrier_id = v_carrier and lower(btrim(d.policy_number)) = lower(v_policy)
          and d.writing_npn = v_npn and d.duplicate_of_deal_id is null) then
    return public.submit_apex_deal_before_coverage_review(p_idempotency_key, p_payload, p_agent_id);
  end if;
  -- Offline requests may reach the server before their earlier draft save.
  -- Store exactly the reviewed payload, never a stale merged form fragment.
  insert into public.deal_drafts (owner_user_id, idempotency_key, current_section, payload)
  values (v_user, p_idempotency_key, 'review', p_payload)
  on conflict (owner_user_id, idempotency_key) do update
     set payload = excluded.payload, current_section = 'review', updated_at = now()
  returning * into v_draft;
  if v_draft.status <> 'draft' then
    raise exception 'This draft is no longer open; refresh before retrying' using errcode = '40001';
  end if;
  v_hash := public.deal_coverage_payload_hash(p_payload, v_agent);
  v_evidence := public.deal_coverage_candidates(v_carrier, v_dob, v_name, v_phone);
  select coalesce(array_agg(x::uuid), '{}'::uuid[]) into v_matches from jsonb_array_elements_text(v_evidence->'ids') x;
  select coalesce(array_agg(x), '{}'::text[]) into v_signals from jsonb_array_elements_text(v_evidence->'signals') x;
  select * into v_review from public.deal_coverage_reviews
   where owner_user_id = v_user and idempotency_key = p_idempotency_key for update;
  -- MP-DEAL-NO-QUEUE: a match is RECORDED, never a hold. The deal posts below either way.
  if cardinality(v_matches) > 0 and v_review.id is null then
    insert into public.deal_coverage_reviews (draft_id, owner_user_id, idempotency_key, agent_id, manager_agent_id,
                                              payload_hash, evidence_hash, matched_deal_ids, match_signals)
    values (v_draft.id, v_user, p_idempotency_key, v_agent, v_manager, v_hash, v_evidence->>'hash', v_matches, v_signals)
    returning * into v_review;
  end if;
  v_result := public.submit_apex_deal_before_coverage_review(p_idempotency_key, p_payload, p_agent_id);
  if v_result->>'dealId' is null then
    raise exception 'Posting returned no durable deal receipt' using errcode = 'P0001';
  end if;
  if v_review.id is not null then
    -- deal_coverage_reviews_check: submitted requires reviewer, time and reason; the auto-post is its own review.
    update public.deal_coverage_reviews
       set matched_deal_ids = case when cardinality(v_matches) > 0 then v_matches else matched_deal_ids end,
           match_signals = case when cardinality(v_matches) > 0 then v_signals else match_signals end,
           evidence_hash = case when cardinality(v_matches) > 0 then v_evidence->>'hash' else evidence_hash end,
           agent_id = v_agent, manager_agent_id = v_manager, payload_hash = v_hash,
           status = 'submitted', deal_id = (v_result->>'dealId')::uuid, version = version + 1,
           reviewed_by = coalesce(reviewed_by, v_user), reviewed_at = coalesce(reviewed_at, now()),
           decision_reason = coalesce(decision_reason, 'auto_posted:no_queue'), updated_at = now()
     where id = v_review.id returning * into v_review;
    return v_result || jsonb_build_object('coverageMatches', cardinality(v_review.matched_deal_ids));
  end if;
  return v_result || jsonb_build_object('coverageMatches', 0);
end;
$function$;
