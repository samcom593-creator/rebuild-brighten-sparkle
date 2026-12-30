-- 2026-12-08 "fix leads" (Sam): leads that should carry client data showed blank, and producers had no leads.
--
-- 1. Lead card: my_lead_detail dropped the mortgage and property fields the purchased dialer files carry,
--    and a lead only ever read its own source. The whitelist now keeps those fields, and my_lead_detail_raw
--    fills what a lead lacks from the other file for the same phone (first or last name must match; the
--    lead's own source wins; existing-policy fields are never borrowed). Phone mask, ssn and bank exclusions
--    are unchanged.
-- 2. Automatic packs: a blend slice may carry "require":"client_data". refill_inventory then only takes
--    leads whose card will show details (marketing: date of birth + street address, never the owner-dropped
--    policyholder inventory; dialer: the file carried a date of birth or an address). morning_leads_blend
--    puts those slices first and keeps the old slices as the fallback, so nobody gets fewer leads.
--    Proven live before this file: 7 agents x 25 leads, 25 of 25 with details, 0.1 to 2.1 seconds.
-- 3. Production pause (Sam 2026-12-08 00:05: no automatic leads without production the prior day): a deal
--    posted today counts too, and a producer's automatic 48-hour inactivity hold is lifted with it.
--    Anyone the owner paused by hand (lead_view_pauses) is never brought back. Non-producers stay paused.
--    This function was live-only until now; this file is its first copy in the repo.
--
-- Applied live 2026-12-08 11:39 Phoenix and recorded; every statement is idempotent.

-- Lead card shows every client field on file; automatic packs take detail-bearing leads first (2026-12-08)
CREATE OR REPLACE FUNCTION public.fn_lead_blend_recipe()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_default jsonb := '[{"source":"marketing","tiers":["A","B"],"share":0.4,"order":"newest"},
                       {"source":"dialer","tiers":["F"],"share":0.4,"order":"oldest"},
                       {"source":"dialer","tiers":["C"],"share":0.2,"order":"oldest"}]'::jsonb;
  v_raw text;
  v jsonb;
  v_sum numeric;
begin
  select s.value into v_raw from public.system_settings s where s.key = 'morning_leads_blend';
  begin
    v := v_raw::jsonb;
  exception when others then
    v := null;
  end;
  if v is null or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) = 0 then
    return v_default;
  end if;
  -- every slice must name a known pool, at least one tier and a positive share
  if exists (
    select 1 from jsonb_array_elements(v) e
     where coalesce(e->>'source','') not in ('marketing','dialer','rewrite','winback')
        or jsonb_typeof(e->'tiers') <> 'array' or jsonb_array_length(e->'tiers') = 0
        or coalesce((e->>'share')::numeric, 0) <= 0) then
    return v_default;
  end if;
  -- normalise shares so they sum to 1
  select sum((e->>'share')::numeric) into v_sum from jsonb_array_elements(v) e;
  -- "require":"client_data" marks a slice that only takes leads with client details on file (2026-12-08)
  return (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'source', e->>'source', 'tiers', e->'tiers',
            'share', round((e->>'share')::numeric / v_sum, 4),
            'order', case when e->>'order' = 'oldest' then 'oldest' else 'newest' end,
            'require', case when e->>'require' = 'client_data' then 'client_data' end))
          order by ord)
          from jsonb_array_elements(v) with ordinality t(e, ord));
exception when others then
  return v_default;
end;
$function$;

CREATE OR REPLACE FUNCTION galaxy_operations.refill_inventory(p_states text[], p_limit integer, p_recipe jsonb, p_held text[], p_released text[], p_sold uuid[], p_book_snapshot pg_snapshot)
 RETURNS TABLE(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text, age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, slice integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
 SET jit TO 'off'
AS $function$
declare
  r jsonb := coalesce(p_recipe, public.fn_lead_blend_recipe());
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 25));
begin
  return query
  with recipe as (
    select (t.ord - 1)::integer as slice, t.e->>'source' as source,
           array(select jsonb_array_elements_text(t.e->'tiers')) as tiers,
           (t.e->>'share')::numeric as share,
           coalesce(t.e->>'order', 'newest') as ord,
           coalesce(t.e->>'require', '') = 'client_data' as need_data
      from jsonb_array_elements(r) with ordinality t(e, ord)
  ), floors as (
    select rc.slice, floor(rc.share * v_limit)::integer as q from recipe rc
  ), quota as (
    -- floors by share; the rounding remainder goes to the first slice
    select f.slice, f.q + case when f.slice = 0 then v_limit - (select sum(q) from floors) else 0 end as q from floors f
  ), released as materialized (
    select unnest(p_released) as phone10
  ), windows as (
    select rc.*, greatest(40, 4 * q.q) as win
    from recipe rc join quota q using (slice)
  ), shortlist as materialized (
    select rc.slice, rc.ord, h.rid, h.tier_rank
    from windows rc
    cross join lateral (
      -- The global first N must occur in the first N of its own state
      -- and tier. Preserve recipe priority when merging these sorted heads.
      select b.rid, tr.tier_rank, b.lead_age_days, b.phone10
      from (select distinct s.state from unnest(p_states) s(state)) st
      cross join lateral (
        select t.tier, min(t.ord) as tier_rank
        from unnest(rc.tiers) with ordinality t(tier, ord) group by t.tier
      ) tr
      cross join lateral (
        with available as not materialized (
          select p.rid, p.phone10, p.lead_age_days
          from public.mat_lead_pool p
          where p.source = rc.source and p.tier = tr.tier and upper(btrim(p.state)) = st.state
            and p.phone10 ~ '^[0-9]{10}$'
            and not coalesce(p.dnc, false)
            and not coalesce((p.flags->>'dnc')::boolean, false)
            and not coalesce((p.flags->>'true_dnc')::boolean, false)
            and not coalesce((p.flags->>'import_review_required')::boolean, false)
            and (not coalesce((p.flags->>'current_client')::boolean, false)
                 or p.phone10 in (select r.phone10 from released r))
            and not exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null)
            -- 2026-12-08 (Sam: "leads that are supposed to have client data just don't"): a slice marked
            -- require=client_data only takes leads whose card will show client details. Marketing: date of
            -- birth and street address on file, never the owner-dropped policyholder inventory. Dialer: the
            -- purchased file carried a date of birth or an address.
            and (not rc.need_data
                 or (rc.source = 'marketing'
                     and not coalesce((p.flags->>'pos_inventory')::boolean, false)
                     and exists (select 1 from public.client_leads cdl
                                  where cdl.id = p.lead_id and cdl.dob is not null
                                    and nullif(btrim(cdl.street_address), '') is not null))
                 or (rc.source = 'dialer'
                     and exists (select 1 from public.readymode_leads rml
                                  where rml.phone10 = p.phone10
                                    and (nullif(btrim(rml.attrs->>'Date Of Birth'), '') is not null
                                         or nullif(btrim(rml.attrs->>'Property Address'), '') is not null
                                         or nullif(btrim(rml.address), '') is not null))))
        )
        (select a.* from available a where rc.ord = 'oldest'
         order by a.lead_age_days desc nulls last, a.phone10 limit rc.win)
        union all
        (select a.* from available a where rc.ord <> 'oldest'
         order by a.lead_age_days asc nulls last, a.phone10 limit rc.win)
      ) b
      order by tr.tier_rank, case when rc.ord = 'oldest' then -b.lead_age_days else b.lead_age_days end asc nulls last, b.phone10
      limit rc.win
    ) h
  ), window_pick as materialized (
    select p.source, p.lead_id, p.phone10, p.first_name, p.last_name, p.email,
           p.state, p.age, p.tier, p.tags, p.flags, p.lead_age_days, p.under_9mo,
           s.slice, s.ord, s.tier_rank
    from shortlist s join public.mat_lead_pool p using (rid)
  ), ids as (
    select array(select distinct w.lead_id from window_pick w where w.lead_id is not null) as wanted
  ), known_sales as materialized (
    select unnest(p_sold) as lead_id
  ), possible_new_sales as materialized (
    -- An unrelated concurrent transaction must not make every recipient
    -- read the book again. Only native sales can back v_leads_sold_already.
    -- Use its exact phone normalization, then let the live view adjudicate
    -- releases and pending policies for any newly matching identity.
    select distinct l.id as lead_id
    from window_pick w join public.client_leads l on l.id=w.lead_id
    where p_book_snapshot::text is distinct from pg_current_snapshot()::text
      and not exists(select 1 from known_sales s where s.lead_id=l.id)
      and exists(select 1 from public.deals d
                 where right(regexp_replace(coalesce(d.client_phone,''),'[^0-9]','','g'),10)=l.phone_digits)
  ), sup as materialized (
    select d.lead_id from ids cross join lateral galaxy_operations.refill_dnc_ids(ids.wanted) d(lead_id)
    union all select s.lead_id from known_sales s
    union all
    select s.lead_id from public.v_leads_sold_already s
    where exists(select 1 from possible_new_sales)
      and s.lead_id = any(array(select n.lead_id from possible_new_sales n))
  ), held_phones as materialized (
    select unnest(p_held) as phone10
  ), cand as (
    select w.* from window_pick w
     where (not coalesce((w.flags->>'current_client')::boolean,false)
            or p_book_snapshot::text = pg_current_snapshot()::text
            or w.phone10 in (select live.phone10 from public.released_book_phones live))
       and w.phone10 not in (select h.phone10 from held_phones h)
       and (w.flags->>'replaced_phone10' is null or w.flags->>'replaced_phone10' not in (select h.phone10 from held_phones h))
       and not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10 and i.status = 'do_not_call')
       and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = w.phone10)
       and not exists (select 1 from public.readymode_dialer_calls c
                        where c.lead_phone10 = w.phone10 and lower(coalesce(c.disposition, '')) = 'do not call')
       and not exists (select 1 from public.lead_resale_ledger rl where rl.phone10 = w.phone10)
       and (w.lead_id is null or not exists (select 1 from sup s where s.lead_id = w.lead_id))
  ), one as (
    -- one row per phone: the earliest slice that holds it wins, then the best tier in that slice
    select c.*, row_number() over (partition by c.phone10 order by c.slice, c.tier_rank, c.lead_age_days asc nulls last) as pr
      from cand c
  ), ranked as (
    select o.*, row_number() over (
             partition by o.slice
             order by o.tier_rank,
                      case when o.ord = 'oldest' then -o.lead_age_days else o.lead_age_days end asc nulls last,
                      o.phone10) as rn
      from one o where o.pr = 1
  ), primary_pick as (
    select k.* from ranked k join quota q on q.slice = k.slice where k.rn <= q.q
  ), short as (
    select v_limit - count(*) as n from primary_pick
  ), spill as (
    select k.* from ranked k
     where not exists (select 1 from primary_pick pp where pp.phone10 = k.phone10)
     order by k.slice, k.rn
     limit (select greatest(0, n) from short)
  )
  select x.source, x.lead_id, x.phone10, x.first_name, x.last_name, x.email, x.state, x.age, x.tier, x.tags,
         x.flags, x.lead_age_days, x.under_9mo, x.slice
    from (select * from primary_pick union all select * from spill) x
   order by x.slice, x.rn;
end;
$function$;

CREATE OR REPLACE FUNCTION public.my_lead_detail(p_item uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select jsonb_build_object('source', payload->'source','detail',coalesce((
   select jsonb_object_agg(e.key, case when jsonb_typeof(e.value)='string'
     then to_jsonb(public.mask_lead_phone_text(e.value #>> '{}')) else e.value end)
   from jsonb_each(coalesce(payload->'detail','{}'::jsonb)) e
   where jsonb_typeof(e.value) in ('string','number','boolean') and e.key in (
     'date_of_birth','street_address','city','state','zip','timezone','email','alt_email','tobacco',
     'beneficiary','burial_type','existing_policy_number','existing_policy_carrier','existing_policy_date',
     'existing_policy_product','existing_policy_face_amount','existing_policy_annual_premium','existing_policy_monthly_premium',
     'original_agent','loan_amount','loan_type','interest_rate','lien_balance','estimated_property_value',
     'estimated_equity','lender_name','last_sale_date','last_sale_amount','military_status','veteran_status',
     'lead_type','lead_pack','notes','times_dialed','last_disposition','carrier_discussed','product_discussed',
     'face_amount','monthly_premium','draft_day','payment_method','call_date','original_call_agent',
     'call_duration_seconds','carrier','product','policy_number','annual_premium','effective_date','policy_status',
     'lead_source','dialer_campaign','source_file','last_call_type','last_call_at','last_call_seconds','last_call_agent','times_called',
     -- 2026-12-08: the mortgage and property fields the purchased dialer files carry were being dropped here
     'property_address','property_city','property_state','property_zip','property_type','mailing_address','mailing_state',
     'mailing_zip','home_value','county','loan_date','interest_rate_type','credit','payment_history','apex_notes'
   )), '{}'::jsonb))
 from (select public.my_lead_detail_raw(p_item) as payload) detail;
$function$;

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

  return jsonb_build_object('source', v.source_kind, 'detail', coalesce(v_detail, '{}'::jsonb));
end $function$;

update public.system_settings set value = '[{"source":"marketing","tiers":["A","B","C","D"],"share":0.40,"order":"newest","require":"client_data"},{"source":"dialer","tiers":["F"],"share":0.36,"order":"oldest","require":"client_data"},{"source":"dialer","tiers":["C"],"share":0.18,"order":"oldest","require":"client_data"},{"source":"marketing","tiers":["A","B"],"share":0.02,"order":"newest"},{"source":"dialer","tiers":["F"],"share":0.02,"order":"oldest"},{"source":"dialer","tiers":["C"],"share":0.02,"order":"oldest"}]' where key = 'morning_leads_blend';

CREATE OR REPLACE FUNCTION galaxy_operations.fn_autopilot_production_gate(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_from timestamptz; v_held int := 0; v_lifted int := 0; v_list jsonb;
begin
  if coalesce(lower(btrim((select s.value from public.system_settings s where s.key='autopilot_production_gate_enabled'))),'true') <> 'true' then
    return jsonb_build_object('skipped','autopilot_production_gate_enabled is not true');
  end if;
  -- "day prior": Monday looks back over Fri-Sun, every other day looks back one day (Phoenix)
  v_from := ((v_today - case when extract(isodow from v_today)=1 then 3 else 1 end)::timestamp at time zone 'America/Phoenix');
  create temp table _gate on commit drop as
  select g.user_id, g.display_name,
    -- grace: first 7 days after hire, or through the first Monday on/after hire, whichever is later
    (v_today <= (g.created_at at time zone 'America/Phoenix')::date + ((8 - extract(isodow from (g.created_at at time zone 'America/Phoenix')::date)::int) % 7)
      or v_today <= (g.created_at at time zone 'America/Phoenix')::date + 7) as grace,
    exists (select 1 from public.deals d left join public.deal_comp_splits s on s.deal_id=d.id
            where (d.agent_id in (select a2.id from public.agents a2 where a2.user_id=g.user_id) or s.partner_agent_id in (select a2.id from public.agents a2 where a2.user_id=g.user_id))
              -- 2026-12-08: a deal posted today counts too, so a sale puts an agent back on the same day
              and d.posted_at >= v_from
              and d.duplicate_of_deal_id is null and d.status::text <> 'draft') as produced
  from public.agents g
  where g.user_id is not null and g.canonical_agent_id is null and g.status::text='active';
  select jsonb_agg(display_name order by display_name) into v_list from _gate where not grace and not produced;
  if not p_dry_run then
    update public.lead_agent_holds h set lifted_at=now()
     where h.lifted_at is null
       -- never bring back someone the owner paused by hand (lead_view_pauses)
       and not galaxy_operations.lead_view_paused(h.user_id)
       and ((h.reason='autopilot: no production the prior day'
             and h.user_id in (select user_id from _gate where grace or produced))
         -- 2026-12-08: a producer who sells off other leads was losing automatic leads for good to the
         -- 48-hour inactivity hold (Jontay Taylor: 23 deals in 7 days, zero leads). Producers come back on.
         or (h.reason='No recorded website lead work for 48 hours'
             and h.user_id in (select user_id from _gate where produced)));
    get diagnostics v_lifted = row_count;
    insert into public.lead_agent_holds(user_id, held_at, reason)
    select distinct x.user_id, now(), 'autopilot: no production the prior day' from _gate x
    where not x.grace and not x.produced
      and not exists (select 1 from public.lead_agent_holds h where h.user_id=x.user_id and h.lifted_at is null);
    get diagnostics v_held = row_count;
  end if;
  return jsonb_build_object('today',v_today,'window_from',v_from,'paused_new',v_held,'released',v_lifted,
    'eligible',(select count(*) from _gate where grace or produced),'would_pause',coalesce(jsonb_array_length(v_list),0),'names',v_list);
end $function$;
revoke all on function galaxy_operations.fn_autopilot_production_gate(boolean) from public, anon, authenticated;
