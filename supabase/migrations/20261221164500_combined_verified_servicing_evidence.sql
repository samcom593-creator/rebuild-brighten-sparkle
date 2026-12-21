create or replace function public.combined_service_policy_detail(p_policy_number text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with policy as materialized (
    select a.*,
      regexp_replace(lower(a.insured), '[^a-z0-9]', '', 'g') as client_name,
      substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as client_phone
    from public.combined_policy_archive a
    where a.policy_number = p_policy_number and (select public.is_sam())
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'Product', nullif(btrim(a.product), ''),
    'Writing agent', nullif(btrim(a.writing_agent), ''),
    'Writing code', nullif(btrim(a.details->>'Writing Code'), ''),
    'State of issue', nullif(btrim(a.details->>'State of Issue'), ''),
    'Client address', nullif(btrim(a.details->>'Address'), ''),
    'Client email (Galaxy)', lead.email,
    'Date of birth', nullif(btrim(a.details->>'DOB'), ''),
    'Gender', nullif(btrim(a.details->>'Gender'), ''),
    'Beneficiary (Galaxy)', lead.beneficiary,
    'Application date', nullif(btrim(a.details->>'Application Date'), ''),
    'Submitted', nullif(btrim(a.details->>'Submitted Time'), ''),
    'Issue date', nullif(btrim(a.details->>'Issue Date'), ''),
    'Effective date', nullif(btrim(a.effective_date), ''),
    'Scheduled draft day (Galaxy)', draft.day_of_month,
    'Last confirmed draft', nullif(btrim(a.details->>'Last Draft Date'), ''),
    'Paid through', nullif(btrim(a.details->>'Paid Through Date'), ''),
    'Confirmed draft method', case when nullif(btrim(a.details->>'Last Draft Date'), '') is not null
      then 'Preauthorized checking (PAC)' end,
    'Bank account (Galaxy)', identity.bank_last4,
    'Social Security (Galaxy)', identity.ssn_last4,
    'Recording call ID', recording.call_id,
    'Client recording call ID', client_recording.call_id,
    'Termination date', nullif(btrim(a.details->>'Termination Date'), ''),
    'Recorded on', a.observed_on
  ))
  from policy a
  left join lateral (
    select
      case when count(distinct nullif(btrim(l.beneficiary), '')) = 1 then min(nullif(btrim(l.beneficiary), '')) end as beneficiary,
      case when count(distinct nullif(lower(btrim(l.email)), '')) = 1 then min(nullif(lower(btrim(l.email)), '')) end as email
    from public.client_leads l
    where upper(btrim(l.policy_number)) = a.policy_number
      and lower(l.policy_carrier) ~ '(combined|chubb)'
      and (l.phone_digits = a.client_phone
        or regexp_replace(lower(concat(l.first_name, l.last_name)), '[^a-z0-9]', '', 'g') = a.client_name)
  ) lead on true
  left join lateral (
    select case when count(distinct d.draft_day) = 1 then min(d.draft_day) end as day_of_month
    from public.deals d
    join public.carriers c on c.id = d.carrier_id
    where upper(btrim(d.policy_number)) = a.policy_number
      and lower(c.name) ~ '(combined|chubb)'
      and d.duplicate_of_deal_id is null and d.draft_day between 1 and 31
      and (substring(regexp_replace(d.client_phone, '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') = a.client_phone
        or regexp_replace(lower(concat(d.client_first_name, d.client_last_name)), '[^a-z0-9]', '', 'g') = a.client_name)
  ) draft on true
  left join lateral (
    select case when count(distinct bank) = 1 then 'Ending in ' || min(bank) end as bank_last4,
           case when count(distinct ssn) = 1 then 'Ending in ' || min(ssn) end as ssn_last4
    from (
      select case when cl.bank_account_number ~ '^[0-9][0-9 -]{2,22}[0-9]$'
                    and length(regexp_replace(cl.bank_account_number, '[^0-9]', '', 'g')) >= 4
                    then right(regexp_replace(cl.bank_account_number, '[^0-9]', '', 'g'), 4) end as bank,
             case when cl.ssn_last4 ~ '^[0-9]{4}$' then cl.ssn_last4 end as ssn
      from public.agentlink_book b
      join public.agentlink_clients cl on cl.insuracloud_pipeline_client_id = b.pipeline_client_id
      where upper(btrim(b.policy_number)) = a.policy_number
        and lower(b.carrier) ~ '(combined|chubb)'
        and substring(regexp_replace(cl.phone, '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') = a.client_phone
        and regexp_replace(lower(concat(cl.first_name, cl.last_name)), '[^a-z0-9]', '', 'g') = a.client_name
    ) verified
  ) identity on true
  left join lateral (
    select p.call_id
    from public.readymode_booking_packets p
    where a.policy_number in (upper(btrim(p.policy_number)), upper(btrim(p.booked_policy_number)))
      and lower(p.carrier) ~ '(combined|chubb)'
      and exists (
        select 1 from public.readymode_call_transcripts t
        where t.call_id = p.call_id and nullif(btrim(t.raw_text), '') is not null
      )
    order by p.call_at desc nulls last, p.call_id
    limit 1
  ) recording on true
  left join lateral (
    select r.id as call_id
    from public.readymode_dialer_calls r
    where r.lead_phone10 = a.client_phone
      and regexp_replace(lower(concat(r.lead_first_name, r.lead_last_name)), '[^a-z0-9]', '', 'g') = a.client_name
      and exists (
        select 1 from public.readymode_call_transcripts t
        where t.call_id = r.id and nullif(btrim(t.raw_text), '') is not null
      )
    order by r.call_started_at desc, r.id
    limit 1
  ) client_recording on true
$$;
