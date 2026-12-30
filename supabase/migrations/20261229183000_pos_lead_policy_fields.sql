-- Policyholder (POS) leads carry the whole policy, everywhere an agent looks (Sam, 2026-12-29:
-- "make sure POS leads has everything ... policy number, policy start date, product, everything").
--
-- 1. Lead card: My Leads draws a policyholder card from the pack item's attrs, and the lead pool never copied
--    policy number, start date, face, annual premium or original agent onto items. 2,297 of 2,305 live POS
--    cards had no start date and 704 said "Face amount not on file" while the lead row had it.
--    A BEFORE INSERT trigger now copies the policy fields from client_leads onto every new item; keys the
--    item already has always win, and a failed lookup never blocks a hand-out.
-- 2. Lead detail: the policyholder section adds the policy status and paid-to date the import already stores.
-- 3. One-time fill of live items (already applied 2026-12-29 ~10:30 Phoenix; idempotent, adds missing keys only).

create or replace function galaxy_operations.pos_item_policy_fields(p_lead uuid)
returns jsonb language sql stable security definer set search_path to '' as $f$
  select jsonb_strip_nulls(jsonb_build_object(
      'policy_number', nullif(btrim(l.policy_number), ''), 'policy_date', l.policy_date::text,
      'policy_face_amount', l.policy_face_amount, 'policy_annual_premium', l.policy_annual_premium,
      'policy_monthly_premium', l.policy_monthly_premium, 'policy_product', nullif(btrim(l.policy_product), ''),
      'policy_carrier', nullif(btrim(l.policy_carrier), ''), 'original_agent', nullif(btrim(l.original_agent), ''),
      'policy_standing', nullif(btrim(l.raw->>'sheet_status'), ''), 'paid_to_date', nullif(btrim(l.raw->>'paid_to_date'), '')))
  from public.client_leads l where l.id = p_lead and l.has_existing_policy
$f$;
revoke all on function galaxy_operations.pos_item_policy_fields(uuid) from public, anon, authenticated;

create or replace function galaxy_operations.enrich_pos_bundle_item()
returns trigger language plpgsql security definer set search_path to '' as $f$
declare e jsonb;
begin
  if new.lead_id is null then return new; end if;
  begin
    e := galaxy_operations.pos_item_policy_fields(new.lead_id);
    if e is not null and e <> '{}'::jsonb then new.attrs := e || coalesce(new.attrs, '{}'::jsonb); end if;
  exception when others then
    return new;   -- a card detail is never worth a failed hand-out
  end;
  return new;
end $f$;
revoke all on function galaxy_operations.enrich_pos_bundle_item() from public, anon, authenticated;

drop trigger if exists trg_lead_bundle_items_pos_policy_fields on public.lead_bundle_items;
create trigger trg_lead_bundle_items_pos_policy_fields before insert on public.lead_bundle_items
  for each row execute function galaxy_operations.enrich_pos_bundle_item();

-- 3. live items: add the missing policy keys (existing keys win)
update public.lead_bundle_items i
   set attrs = f.e || coalesce(i.attrs, '{}'::jsonb)
  from (select i2.id, galaxy_operations.pos_item_policy_fields(i2.lead_id) e
          from public.lead_bundle_items i2
          join public.lead_bundles b on b.id = i2.bundle_id and b.archived_at is null
         where i2.removed_at is null and i2.lead_id is not null) f
 where f.id = i.id and f.e is not null and f.e <> '{}'::jsonb
   and (f.e - array(select jsonb_object_keys(coalesce(i.attrs, '{}'::jsonb)))) <> '{}'::jsonb;

-- 2. lead detail (production body of 2026-12-29, md5(prosrc) 26a9a3ea3b46f9f4eae8b0694dab4e1d, plus two keys)
CREATE OR REPLACE FUNCTION public.my_lead_detail_raw(p_item uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v record; v_detail jsonb := '{}'::jsonb; v_file jsonb; v_fill jsonb;
begin
  select i.* into v
  from public.lead_bundle_items i
  join public.lead_bundles b on b.id = i.bundle_id and b.archived_at is null
  where i.id = p_item and i.removed_at is null and not galaxy_operations.website_lead_book_held(i.id);
  if v.id is null then
    raise exception 'That lead is no longer in a live bundle.' using errcode = '22023';
  end if;
  if not (public.can_view_sold_calls() or exists (
        select 1 from public.lead_bundle_grants g
        where g.bundle_id = v.bundle_id and g.user_id = auth.uid() and g.revoked_at is null)) then
    raise exception 'This lead is not assigned to you.' using errcode = '42501';
  end if;

  if v.source_kind = 'marketing' then
    select jsonb_strip_nulls(jsonb_build_object(
      'date_of_birth', l.dob,
      'street_address', l.street_address, 'city', l.city, 'zip', l.zip, 'timezone', l.timezone,
      'alt_phone', nullif(right(regexp_replace(coalesce(l.phone_alt, ''), '[^0-9]', '', 'g'), 10), ''),
      'alt_email', l.email_alt,
      'beneficiary', l.beneficiary, 'burial_type', l.burial_type,
      'existing_policy_number', l.policy_number, 'existing_policy_carrier', l.policy_carrier,
      'existing_policy_date', l.policy_date, 'existing_policy_product', l.policy_product,
      'existing_policy_face_amount', l.policy_face_amount,
      'existing_policy_annual_premium', l.policy_annual_premium,
      'existing_policy_monthly_premium', l.policy_monthly_premium,
      'existing_policy_status', nullif(btrim(l.raw->>'sheet_status'), ''),
      'existing_policy_paid_to_date', nullif(btrim(l.raw->>'paid_to_date'), ''),
      'original_agent', l.original_agent,
      'loan_amount', l.loan_amount, 'loan_type', l.loan_type, 'interest_rate', l.interest_rate,
      'lien_balance', l.lien_balance, 'estimated_property_value', l.estimated_property_value,
      'estimated_equity', l.estimated_equity, 'lender_name', l.lender_name,
      'last_sale_date', l.last_sale_date, 'last_sale_amount', l.last_sale_amount,
      'military_status', l.military_status, 'veteran_status', l.veteran_status,
      'lead_type', l.lead_type, 'lead_pack', l.lead_pack, 'notes', l.notes,
      'times_dialed', nullif(l.dial_count, 0), 'last_disposition', l.last_disposition))
    into v_detail
    from public.client_leads l
    where (v.lead_id is not null and l.id = v.lead_id)
       or (v.lead_id is null and right(regexp_replace(coalesce(l.phone_digits, l.phone_e164, ''), '[^0-9]', '', 'g'), 10) = coalesce(v.attrs->>'replaced_phone10', v.phone10))
    limit 1;

  elsif v.source_kind = 'rewrite' then
    select jsonb_strip_nulls(jsonb_build_object(
      'date_of_birth', p.client_dob,
      'street_address', p.client_street, 'city', p.client_city, 'state', p.client_state, 'zip', p.client_zip,
      'email', p.client_email, 'ssn_last4', p.ssn_last4, 'tobacco', p.tobacco,
      'health_notes', p.health_notes, 'carrier_discussed', p.carrier, 'product_discussed', p.product,
      'face_amount', p.face_amount, 'monthly_premium', p.monthly_premium,
      'draft_day', p.draft_day, 'payment_method', p.payment_method_type, 'bank_name', p.bank_name,
      'beneficiaries', p.beneficiaries, 'call_summary', p.call_summary, 'key_points', p.key_points,
      'call_date', p.call_at, 'original_call_agent', p.agent_raw,
      'call_recording', dc.recording_url, 'call_duration_seconds', dc.duration_seconds,
      'transcript_excerpt', p.transcript_excerpt,
      'missing_fields', p.missing_fields))
    into v_detail
    from public.readymode_booking_packets p
    left join public.readymode_dialer_calls dc on dc.id = p.call_id
    where dc.lead_phone10 = v.phone10
       or nullif(right(regexp_replace(coalesce(p.client_phone, ''), '[^0-9]', '', 'g'), 10), '') = coalesce(v.attrs->>'replaced_phone10', v.phone10)
    order by (dc.lead_phone10 = v.phone10) desc nulls last, p.call_at desc nulls last limit 1;

  elsif v.source_kind = 'winback' then
    select jsonb_strip_nulls(jsonb_build_object(
      'date_of_birth', d.client_dob,
      'carrier', c.name, 'product', d.product_sold, 'policy_number', d.policy_number,
      'monthly_premium', d.monthly_premium, 'annual_premium', d.annual_premium,
      'face_amount', d.face_amount, 'effective_date', d.effective_date,
      'policy_status', coalesce(d.policy_status_standard, d.status),
      'payment_method', d.payment_method, 'draft_day', d.draft_day,
      'original_agent', a.display_name, 'lead_source', d.lead_source, 'notes', d.notes))
    into v_detail
    from public.deals d
    left join public.carriers c on c.id = d.carrier_id
    left join public.agents a on a.id = d.agent_id
    where right(regexp_replace(coalesce(d.client_phone, ''), '[^0-9]', '', 'g'), 10) = coalesce(v.attrs->>'replaced_phone10', v.phone10)
    -- the client may ALSO have a newer active/submitted deal on the same phone;
    -- the win-back pitch is about the policy that LAPSED, so prefer it
    -- (v_pool_winback's own predicate), newest-first only as the tiebreak.
    -- coalesce(..., false) is LOAD-BEARING: policy_status_standard is NULL on
    -- most rows, false OR (NULL ~* ...) = NULL, and DESC sorts NULLs first —
    -- without it the submitted rows outsort the lapsed one (proven live).
    order by coalesce(lower(coalesce(d.status, '')) in ('lapsed', 'cancelled')
              or d.policy_status_standard ~* 'laps|cancel|withdrawn|declined|not taken', false) desc,
             d.posted_at desc nulls last
    limit 1;

  elsif v.source_kind = 'dialer' then
    -- The lead's own ReadyMode file: address, and every field the purchased list carried (date of birth,
    -- beneficiary, policy, mortgage ...). Bookkeeping columns the agent cannot use are left out.
    select jsonb_strip_nulls(jsonb_build_object(
             'street_address', l.address, 'city', l.city, 'zip', l.zip, 'email', l.email,
             'dialer_campaign', l.campaign, 'source_file', l.batch_name))
           || coalesce((select jsonb_object_agg(k.key, k.value)
                          from (select lower(regexp_replace(btrim(e.key), '[^A-Za-z0-9]+', '_', 'g')) as key, e.value
                                  from jsonb_each_text(l.attrs) e) k
                         where k.key not in ('external_id', 'ready_priority', 'record_created_date', 'source_created_date',
                                             'data_source', 'benefitinbps', 'benefit_bps', 'candidate_type', 'age', 'name')), '{}'::jsonb)
      into v_file
      from public.readymode_leads l
     where l.phone10 = v.phone10
     order by l.rm_lead_id desc limit 1;
    select jsonb_strip_nulls(jsonb_build_object(
      'last_call_type', dc.campaign_name, 'last_call_at', dc.call_started_at,
      'last_call_seconds', dc.duration_seconds, 'last_disposition', dc.disposition,
      'last_call_agent', dc.agent_raw, 'email', dc.lead_email, 'call_notes', dc.notes,
      'call_recording', dc.recording_url,
      'times_called', (select count(*) from public.readymode_dialer_calls x where x.lead_phone10 = v.phone10)))
    into v_detail
    from public.readymode_dialer_calls dc
    where dc.lead_phone10 = v.phone10
    order by dc.call_started_at desc nulls last limit 1;
    v_detail := coalesce(v_file, '{}'::jsonb) || coalesce(v_detail, '{}'::jsonb);
  end if;

  -- 2026-12-08 (Sam: leads that should carry client data showed blank): the same person is often in both the
  -- purchased marketing list and the dialer file. Fill what this lead's own source lacks from the other one,
  -- same phone and a matching first or last name. The lead's own source always wins. Existing-policy fields
  -- are never borrowed: policyholder inventory stays an owner drop.
  if v.source_kind = 'dialer' then
    select jsonb_strip_nulls(jsonb_build_object(
      'date_of_birth', l.dob, 'street_address', l.street_address, 'city', l.city, 'zip', l.zip,
      'alt_email', l.email_alt, 'beneficiary', l.beneficiary, 'burial_type', l.burial_type,
      'loan_amount', l.loan_amount, 'loan_type', l.loan_type, 'interest_rate', l.interest_rate,
      'lien_balance', l.lien_balance, 'estimated_property_value', l.estimated_property_value,
      'estimated_equity', l.estimated_equity, 'lender_name', l.lender_name,
      'last_sale_date', l.last_sale_date, 'last_sale_amount', l.last_sale_amount,
      'military_status', l.military_status, 'veteran_status', l.veteran_status))
    into v_fill
    from public.client_leads l
    where l.phone_digits in (v.phone10, '1' || v.phone10)
      and ((btrim(coalesce(v.last_name, '')) <> '' and lower(btrim(l.last_name)) = lower(btrim(v.last_name)))
        or (btrim(coalesce(v.first_name, '')) <> '' and lower(btrim(l.first_name)) = lower(btrim(v.first_name))))
    order by (l.dob is not null) desc, (nullif(btrim(l.street_address), '') is not null) desc
    limit 1;
  elsif v.source_kind = 'marketing' then
    select jsonb_strip_nulls(jsonb_build_object('street_address', l.address, 'city', l.city, 'zip', l.zip))
           || coalesce((select jsonb_object_agg(k.key, k.value)
                          from (select lower(regexp_replace(btrim(e.key), '[^A-Za-z0-9]+', '_', 'g')) as key, e.value
                                  from jsonb_each_text(l.attrs) e where btrim(coalesce(e.value, '')) <> '') k
                         where k.key not in ('external_id', 'ready_priority', 'record_created_date', 'source_created_date',
                                             'data_source', 'benefitinbps', 'benefit_bps', 'candidate_type', 'age', 'name')), '{}'::jsonb)
      into v_fill
      from public.readymode_leads l
     where l.phone10 = v.phone10
       and ((btrim(coalesce(v.last_name, '')) <> '' and lower(btrim(l.last_name)) = lower(btrim(v.last_name)))
         or (btrim(coalesce(v.first_name, '')) <> '' and lower(btrim(l.first_name)) = lower(btrim(v.first_name))))
     order by l.rm_lead_id desc limit 1;
  end if;
  if v_fill is not null and v_fill <> '{}'::jsonb then
    v_detail := v_fill || coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(v_detail, '{}'::jsonb)) e
                                     where not (jsonb_typeof(e.value) = 'string' and btrim(e.value #>> '{}') = '')), '{}'::jsonb);
  end if;

  v_detail := galaxy_operations.client_birth_details(v.phone10,v.first_name,v.last_name)
      || jsonb_strip_nulls(coalesce(v_detail,'{}'::jsonb));
  return jsonb_build_object('source', v.source_kind, 'detail', coalesce(v_detail, '{}'::jsonb));
end $function$;
