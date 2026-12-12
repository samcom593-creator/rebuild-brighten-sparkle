-- A second participant can post against the original application. Only the writer
-- can allocate AP or authorize private file access for a partner who claimed it.
begin;
set local lock_timeout = '2s';
alter table public.deal_comp_splits
  add column if not exists partner_initiated boolean not null default false,
  add column if not exists partner_proposed_share_percent numeric(5,2)
    check (partner_proposed_share_percent between 0.01 and 99.99);

-- Keep a declined claim from being silently recreated by another offline retry.
create table if not exists public.deal_split_declined_claims (
  deal_id uuid not null references public.deals(id) on delete cascade,
  partner_agent_id uuid not null references public.agents(id),
  primary key (deal_id, partner_agent_id)
);
alter table public.deal_split_declined_claims enable row level security;
revoke all on public.deal_split_declined_claims from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.deal_split_partner_candidates(p_agent_id uuid, p_search text)
 RETURNS TABLE(agent_id uuid, display_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select a.id, a.display_name
  from public.agents a
  where auth.uid() is not null
    and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid())
    and exists (select 1 from public.agents me where me.id = p_agent_id and
      (me.user_id = auth.uid() or public.apex_is_admin() or
        (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(me.id))))
    and a.user_id is not null
    and a.id <> coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id)
    and a.user_id <> (select me.user_id from public.agents me where me.id = p_agent_id)
    and a.canonical_agent_id is null
    and a.status::text = 'active'
    and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
    and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
    and not public.fn_agent_is_suspended(a.id) and not public.fn_agent_is_roster_excluded(a.id)
    and public.fn_agent_subagency(a.id) is not distinct from public.fn_agent_subagency(p_agent_id)
    and length(btrim(p_search)) between 2 and 100
    and strpos(lower(a.display_name), lower(btrim(p_search))) > 0
  order by a.display_name, a.id
  limit 20;
$function$;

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
        'partnerInitiated',v_split.partner_initiated,'sharePending',v_split.posting_share_percent is null);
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
    select * into v_split from public.deal_comp_splits where deal_id=v_deal for update;
    if not found and v_explicit then
      if exists (select from public.deal_split_declined_claims where deal_id=v_deal and partner_agent_id=v_agent) then
        raise exception 'The writer removed this assist. Ask the writer to add you if this was a shared sale.' using errcode='22023';
      end if;
      insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,posting_share_percent,
          used_partner_portal,partner_posted_at,partner_initiated,partner_proposed_share_percent)
        values(v_deal,v_writer,v_agent,null,false,now(),true,v_pct) on conflict(deal_id) do nothing;
      select * into v_split from public.deal_comp_splits where deal_id=v_deal for update;
    end if;
    if v_split.posting_agent_id is distinct from v_writer or v_split.partner_agent_id is distinct from v_agent then
      raise exception 'This deal already has a comp split with another agent. Ask your manager to correct it.' using errcode='22023';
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
      'compSplit',true,'partnerInitiated',v_split.partner_initiated,'sharePending',v_split.posting_share_percent is null);
  end if;

  v_receipt := public.submit_apex_deal_without_comp_split(p_idempotency_key, p_payload, p_agent_id);
  if v_explicit and v_receipt->>'dealId' is not null and exists (
    select 1 from public.deals d where d.id::text = v_receipt->>'dealId'
      and d.source::text = 'apex_native' and d.agent_id = v_agent
      and d.carrier_id = v_carrier and d.client_dob = v_dob
      and public.deal_coverage_name(d.client_first_name, d.client_last_name) = v_name
      and public.deal_coverage_phone(d.client_phone) = v_phone
  ) then
    insert into public.deal_comp_splits (deal_id, posting_agent_id, partner_agent_id, posting_share_percent, used_partner_portal)
    values ((v_receipt->>'dealId')::uuid, v_agent, v_partner, v_pct, v_using_partner)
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

CREATE OR REPLACE FUNCTION public.attach_posted_deal_partner(p_deal_id uuid, p_partner_id uuid, p_writer_share numeric, p_used_partner_portal boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  writer uuid;
  partner_name text;
  saved public.deal_comp_splits;
begin
  select d.agent_id into writer from public.deals d
  where d.id = p_deal_id and d.agent_id in (select public.pipeline_my_writer_ids())
    and d.source::text = 'apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
  for update;
  if writer is null then raise exception 'Only the writing agent can add a partner to this posted deal.' using errcode = '42501'; end if;
  if p_used_partner_portal is null or p_writer_share is not null and
      (p_writer_share not between 0.01 and 99.99 or p_writer_share <> round(p_writer_share,2)) then
    raise exception 'Use the agreed writer share, or leave it pending.' using errcode = '22023';
  end if;

  select a.display_name into partner_name from public.agents a where a.id = p_partner_id
    and not public.fn_user_login_blocked(a.user_id) and not public.fn_user_is_suspended(a.user_id)
    and not public.fn_agent_is_suspended(a.id);
  if partner_name is null or not exists (select 1 from public.deal_split_partner_candidates(writer,partner_name) candidate
                                         where candidate.agent_id = p_partner_id) then
    raise exception 'Choose an eligible split partner.' using errcode = '22023';
  end if;

  insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,posting_share_percent,used_partner_portal)
  values (p_deal_id,writer,p_partner_id,p_writer_share,p_used_partner_portal)
  on conflict (deal_id) do nothing;
  select * into strict saved from public.deal_comp_splits where deal_id=p_deal_id;
  if saved.posting_agent_id=writer and saved.partner_agent_id=p_partner_id
      and saved.posting_share_percent is null and p_writer_share is not null then
    update public.deal_comp_splits set posting_share_percent=p_writer_share,
      used_partner_portal=case when partner_initiated then p_used_partner_portal else used_partner_portal end
      where deal_id=p_deal_id;
    return p_deal_id;
  end if;
  if saved.posting_agent_id <> writer or saved.partner_agent_id <> p_partner_id
      or saved.posting_share_percent is distinct from p_writer_share or saved.used_partner_portal <> p_used_partner_portal then
    raise exception 'A split is already recorded for this application. Refresh to see it.' using errcode = '22023';
  end if;
  return p_deal_id;
end $function$;


create or replace function public.posted_deal_split(p_deal_id uuid)
returns table (deal_id uuid,viewer_role text,writer_agent_id uuid,writer_name text,partner_agent_id uuid,
  partner_name text,writer_share_percent numeric,partner_proposed_share_percent numeric,partner_initiated boolean,
  partner_posted_at timestamptz,carrier_name text,product text,status text,client_name text,policy_number text,used_partner_portal boolean)
language sql stable security definer set search_path='' as $$
  select d.id,viewer.kind,w.id,w.display_name,p.id,p.display_name,s.posting_share_percent,
    s.partner_proposed_share_percent,s.partner_initiated,s.partner_posted_at,c.name,d.product_sold,d.status::text,
    case when access.details then concat_ws(' ',d.client_first_name,d.client_last_name) end,
    case when access.details then d.policy_number end,s.used_partner_portal
  from public.deal_comp_splits s join public.deals d on d.id=s.deal_id and d.agent_id=s.posting_agent_id
    join public.agents w on w.id=s.posting_agent_id join public.agents p on p.id=s.partner_agent_id
    left join public.carriers c on c.id=d.carrier_id
    cross join lateral (select case when w.id in (select public.pipeline_my_writer_ids()) then 'writer'
      when p.id in (select public.pipeline_my_writer_ids()) then 'partner'
      when public.apex_is_admin() or (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(w.id)) then 'manager' end as kind) viewer
    cross join lateral (select viewer.kind<>'partner' or (s.partner_posted_at is not null
      and (not s.partner_initiated or s.posting_share_percent is not null)) as details) access
  where d.id=p_deal_id and viewer.kind is not null and auth.uid() is not null
    and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid())
$$;

create or replace function public.deal_policy_split_hint(p_agent_id uuid,p_carrier_id uuid,p_policy_number text)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid())
    and exists(select from public.agents a where a.id=p_agent_id and
      (a.id in (select public.pipeline_my_writer_ids()) or public.apex_is_admin()
        or (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(a.id))))
    and public.repost_policy_key(p_policy_number) is not null and exists(
      select from public.deals d join public.agents w on w.id=d.agent_id
      where coalesce(w.canonical_agent_id,w.id)<>coalesce(public.fn_canonical_agent_id(p_agent_id),p_agent_id)
        and d.source::text='apex_native' and d.posted_at is not null and d.duplicate_of_deal_id is null
        and lower(coalesce(d.status,''))<>'draft' and d.carrier_id=p_carrier_id
        and public.repost_policy_key(d.policy_number)=public.repost_policy_key(p_policy_number))
$$;

create or replace function public.remove_partner_claim(p_deal_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare partner uuid;
begin
  perform 1 from public.deals d where d.id=p_deal_id and auth.uid() is not null
    and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid())
    and (d.agent_id in (select public.pipeline_my_writer_ids()) or public.apex_is_admin()) for update;
  if found then
    delete from public.deal_comp_splits where deal_id=p_deal_id and partner_initiated and posting_share_percent is null
      returning partner_agent_id into partner;
    if found then
      insert into public.deal_split_declined_claims(deal_id,partner_agent_id) values(p_deal_id,partner) on conflict do nothing;
      return p_deal_id;
    end if;
  end if;
  raise exception 'Only the writing agent can remove an unconfirmed partner claim.' using errcode='42501';
end $$;

revoke all on function public.posted_deal_split(uuid),public.deal_policy_split_hint(uuid,uuid,text),public.remove_partner_claim(uuid) from public,anon;
grant execute on function public.posted_deal_split(uuid),public.deal_policy_split_hint(uuid,uuid,text),public.remove_partner_claim(uuid) to authenticated;

-- A self-claimed assist cannot open the writer's Ethos notes until the writer accepts it.
create or replace function public.posted_ethos_review_scope(p_deal_id uuid)
returns table (deal_id uuid, policy_key text, writer_id uuid, partner_id uuid, insured_key text, masked_insured text, annual_premium numeric, effective_date date, posted_status text, read_writer boolean, can_write boolean)
language sql stable security definer set search_path = '' as $$
  select d.id,public.fn_carrier_pn_key(d.policy_number),d.agent_id,s.partner_agent_id,
    public.fn_carrier_name_key(concat_ws(' ',d.client_first_name,d.client_last_name)),
    lower(btrim(d.client_first_name) || ' ' || left(btrim(d.client_last_name),1)),d.annual_premium,d.effective_date,d.policy_status_standard,
    public.production_can_read_agent(d.agent_id),
    public.can_complete_pending_policy(d.agent_id) or
    (s.partner_agent_id is not null and public.can_complete_pending_policy(s.partner_agent_id))
  from public.deals d join public.carriers c on c.id=d.carrier_id
  left join public.deal_comp_splits s on s.deal_id=d.id and (not s.partner_initiated or s.posting_share_percent is not null)
  where d.id=p_deal_id and lower(btrim(c.name))='ethos' and d.duplicate_of_deal_id is null
    and auth.uid() is not null and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid()) and
    (public.production_can_read_agent(d.agent_id) or
      (s.partner_agent_id is not null and public.production_can_read_agent(s.partner_agent_id)))
$$;

revoke all on function public.posted_ethos_review_scope(uuid) from public,anon,authenticated;

notify pgrst,'reload schema';

commit;
