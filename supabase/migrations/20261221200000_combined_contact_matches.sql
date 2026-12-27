-- Keep matched contact data separate from the carrier evidence. Rebuild after imports
-- with REFRESH MATERIALIZED VIEW galaxy_operations.combined_contact_matches.
-- A changed insured, DOB or phone invalidates the cached match immediately.
create materialized view if not exists galaxy_operations.combined_contact_matches as
with book as materialized (
 select policy_number, source, regexp_replace(lower(insured),'[^a-z0-9]','','g') nm,
 substring(regexp_replace(details->>'Mobile Phone','[^0-9]','','g') from '^(?:1)?([2-9][0-9]{2}[2-9][0-9]{6})$') ph,
 case when details->>'DOB' ~ '^\d{2}/\d{2}/\d{4}$' then to_date(details->>'DOB','MM/DD/YYYY') when details->>'DOB' ~ '^\d{4}-\d{2}-\d{2}$' then (details->>'DOB')::date end dob,details
 from public.combined_policy_archive
), contacts(src,first_name,last_name,phone,dob,street,city,state,zip,email,pol,carrier,beneficiary) as (
 select 'Leads',first_name,last_name,phone_digits,dob,street_address,city,state,zip,email,policy_number,policy_carrier,beneficiary from public.client_leads where phone_digits in (select ph from book) or dob in (select dob from book)
 union all select 'Legacy',first_name,last_name,phone_digits,dob,street_address,city,state,zip,email,policy_number,policy_carrier,beneficiary from public.client_leads_age_out where phone_digits in (select ph from book) or dob in (select dob from book)
 union all select 'AgentLink',first_name,last_name,phone,date_of_birth,street_address,city,state,zip_code,email,policy_number,pitch_carrier,concat_ws(' ',beneficiary_first_name,beneficiary_last_name) from public.agentlink_clients
 union all select 'Bookings',client_first_name,client_last_name,client_phone,client_dob,client_street,client_city,client_state,client_zip,client_email,coalesce(booked_policy_number,policy_number),carrier,null from public.readymode_booking_packets
 union all select 'Ethos',client_first_name,client_last_name,client_phone,client_dob,client_address,null,null,null,client_email,policy_number,carrier_name,null from public.ethos_book_policies
 union all select 'Dialer',first_name,last_name,phone10,null,address,city,state,zip,email,null,null,null from public.readymode_leads where phone10 in (select ph from book) and nullif(trim(attrs->>'Date Of Birth'),'') is null
 union all select 'Combined',nm,'',ph,dob,details->>'Address',null,null,null,details->>'Email',policy_number,'Combined',null from book where source='carrier'
), matches as (
 select a.policy_number,a.source,c.*
 from book a join contacts c on a.nm=regexp_replace(lower(concat(c.first_name,c.last_name)),'[^a-z0-9]','','g')
 and (a.dob=c.dob or (c.dob is null and a.ph=substring(regexp_replace(c.phone,'[^0-9]','','g') from '^(?:1)?([2-9][0-9]{2}[2-9][0-9]{6})$'))) where length(a.nm)>=4 and nullif(trim(c.first_name),'') is not null and (c.src='Combined' or nullif(trim(c.last_name),'') is not null)
)
, cleaned as (
 select policy_number,src,
 case when trim(street) ~ '[0-9]' and trim(street) ~ '[a-zA-Z]' and length(trim(street)) between 5 and 250
 then concat_ws(', ',trim(street),nullif(trim(city),''),nullif(concat_ws(' ',nullif(trim(state),''),nullif(trim(zip),'')),'')) end addr,
 case when trim(city) ~ '[a-zA-Z]' and trim(state) ~ '^[a-zA-Z]{2}$' then concat_ws(', ',trim(city),upper(trim(state))) end locality,
 case when trim(email) ~* '^[^[:space:]@]+@[^[:space:]@]+[.][a-z]{2,}$'
 and split_part(lower(trim(email)),'@',1) !~ '^(na|n/a|none|noemail|unknown|test|fake|null|nomail|notprovided|noreply)$'
 and lower(trim(email)) !~ '@(example[.]com|noemail[.]com)$' then lower(trim(email)) end mail,
 case when upper(trim(pol))=policy_number and lower(carrier) ~ '(combined|chubb)' then nullif(trim(beneficiary),'') end bene
 from matches
), resolved as (
 select policy_number,
 case when count(distinct regexp_replace(lower(addr),'[^a-z0-9]','','g'))=1 then min(addr) end addr,
 case when count(distinct lower(locality))=1 then min(locality) end locality,
 case when count(distinct mail)=1 then min(mail) end mail,
 case when count(distinct lower(bene))=1 then min(bene) end bene,
 string_agg(distinct src, ', ' order by src) filter(where addr is not null) as addr_source
 from cleaned group by 1
)
select a.policy_number,jsonb_build_array(a.insured,a.details->>'DOB',a.details->>'Mobile Phone') as identity_key,
 r.addr, r.locality, r.mail, r.bene, case when r.addr is not null then r.addr_source end as addr_source
from public.combined_policy_archive a join resolved r using(policy_number)
;
revoke all on galaxy_operations.combined_contact_matches from public, anon, authenticated;
create unique index if not exists combined_contact_matches_policy_idx
  on galaxy_operations.combined_contact_matches(policy_number);

create or replace function public.combined_service_call_list()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', a.policy_number,
    'name', a.insured,
    'status', a.status,
    'source', a.source,
    'product', a.product,
    'phone', case when d.phone10 is null then normalized.phone end,
    'doNotCall', d.phone10 is not null,
    'canViewDetails', access.is_owner,
    'monthlyPremium', case when access.is_owner then nullif(btrim(a.details->>'Monthly Premium'), '') end,
    'annualPremium', case when access.is_owner then nullif(btrim(a.details->>'Annual Premium'), '') end,
    'address', case when access.is_owner then coalesce(nullif(btrim(a.details->>'Address'), ''), cm.addr) end,
    'addressSource', case when access.is_owner then case when nullif(btrim(a.details->>'Address'),'') is not null then 'Policy record' else cm.addr_source end end,
    'locality', case when access.is_owner then cm.locality end,
    'email', case when access.is_owner then cm.mail end,
    'asOf', a.observed_on,
    'effectiveDate', a.effective_date,
    'terminationDate', nullif(a.details->>'Termination Date', ''),
    'lastDraft', nullif(a.details->>'Last Draft Date', ''),
    'paidThrough', nullif(a.details->>'Paid Through Date', '')
  ) order by a.insured, a.policy_number), '[]'::jsonb)
  from public.combined_policy_archive a
  cross join (select (select galaxy_operations.can_view_combined_servicing()) as is_owner,
                     (select public.has_role((select auth.uid()), 'admin'::public.app_role)) as is_admin) access
  cross join lateral (
    select substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as phone
  ) normalized
  left join galaxy_operations.combined_contact_matches cm on cm.policy_number=a.policy_number
    and cm.identity_key=jsonb_build_array(a.insured,a.details->>'DOB',a.details->>'Mobile Phone') and access.is_owner
  left join public.lead_contact_dnc d on d.phone10 = normalized.phone
  where (access.is_owner or access.is_admin) and (a.source = 'carrier' or access.is_owner)
$$;

create or replace function public.combined_service_policy_detail(p_policy_number text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with policy as materialized (
    select a.*,
      regexp_replace(lower(a.insured), '[^a-z0-9]', '', 'g') as client_name,
      substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as client_phone
    from public.combined_policy_archive a
    where a.policy_number = p_policy_number and (select galaxy_operations.can_view_combined_servicing())
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'Product', nullif(btrim(a.product), ''),
    'Writing agent', nullif(btrim(a.writing_agent), ''),
    'Writing code', nullif(btrim(a.details->>'Writing Code'), ''),
    'State of issue', nullif(btrim(a.details->>'State of Issue'), ''),
    'Client address', coalesce(nullif(btrim(a.details->>'Address'), ''), cm.addr),
    'Address source', case when nullif(btrim(a.details->>'Address'),'') is not null then 'Policy record' else cm.addr_source end,
    'Client city and state', case when coalesce(nullif(btrim(a.details->>'Address'), ''), cm.addr) is null then cm.locality end,
    'Client email (Galaxy)', cm.mail,
    'Date of birth', nullif(btrim(a.details->>'DOB'), ''),
    'Gender', nullif(btrim(a.details->>'Gender'), ''),
    'Beneficiary (Galaxy)', coalesce(lead.beneficiary, cm.bene),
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
  left join galaxy_operations.combined_contact_matches cm on cm.policy_number=a.policy_number
    and cm.identity_key=jsonb_build_array(a.insured,a.details->>'DOB',a.details->>'Mobile Phone')
  left join lateral (
    select
      case when count(distinct nullif(btrim(l.beneficiary), '')) = 1 then min(nullif(btrim(l.beneficiary), '')) end as beneficiary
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
