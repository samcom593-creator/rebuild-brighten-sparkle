-- Sam 2026-12-23: "on the Galaxy policy calls leads on that spreadsheet, add a place where I'm able to input
-- their social as well as I'm able to pull up their bank account."
--
-- Combined policy calls (Lead Manager > Combined Calls) already showed the last 4 of the SSN and bank account when the
-- old CRM copy had them. None of the 383 Combined policies had bank numbers there, so Sam now types them in himself.
--
-- Rules:
--   * Owner only: the same gate as the policy details (can_view_combined_servicing: Sam's two logins, live session).
--   * Numbers are encrypted at rest (pgcrypto, key kept in Vault). Only the last 4 is stored in the clear.
--   * The table lives in galaxy_operations, which the API roles cannot reach. Only the functions below touch it.
--   * Every save and every "show full numbers" is logged (who, when, which fields), never the numbers themselves.

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'combined_client_identity_key') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'combined_client_identity_key',
      'Encrypts SSN and bank numbers saved on Combined policy calls'
    );
  end if;
end $$;

create table if not exists galaxy_operations.combined_client_identity (
  policy_number text primary key references public.combined_policy_archive(policy_number) on delete restrict,
  ssn_enc bytea,
  ssn_last4 text,
  routing_enc bytea,
  routing_last4 text,
  account_enc bytea,
  account_last4 text,
  bank_name text,
  account_type text check (account_type in ('Checking', 'Savings')),
  updated_at timestamptz not null default now(),
  updated_by uuid not null
);
alter table galaxy_operations.combined_client_identity enable row level security;
revoke all on galaxy_operations.combined_client_identity from public, anon, authenticated;

create table if not exists galaxy_operations.combined_client_identity_log (
  id bigint generated always as identity primary key,
  policy_number text not null,
  action text not null check (action in ('saved', 'viewed')),
  fields text[] not null default '{}',
  actor uuid not null,
  at timestamptz not null default now()
);
create index if not exists combined_client_identity_log_policy_idx
  on galaxy_operations.combined_client_identity_log (policy_number, at desc);
alter table galaxy_operations.combined_client_identity_log enable row level security;
revoke all on galaxy_operations.combined_client_identity_log from public, anon, authenticated;

create or replace function galaxy_operations.combined_client_identity_key()
returns text
language sql
stable
security definer
set search_path to ''
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'combined_client_identity_key' limit 1
$$;
revoke all on function galaxy_operations.combined_client_identity_key() from public, anon, authenticated;

-- ABA routing check: 3*(d1+d4+d7) + 7*(d2+d5+d8) + (d3+d6+d9) must end in 0.
create or replace function galaxy_operations.is_valid_routing_number(p text)
returns boolean
language sql
immutable
set search_path to ''
as $$
  select p ~ '^[0-9]{9}$' and (
    3 * (substr(p,1,1)::int + substr(p,4,1)::int + substr(p,7,1)::int)
    + 7 * (substr(p,2,1)::int + substr(p,5,1)::int + substr(p,8,1)::int)
    + (substr(p,3,1)::int + substr(p,6,1)::int + substr(p,9,1)::int)
  ) % 10 = 0
$$;

-- Save. A null argument keeps what is on file; an empty string clears that field.
create or replace function public.combined_client_identity_save(
  p_policy_number text,
  p_ssn text default null,
  p_routing text default null,
  p_account text default null,
  p_bank_name text default null,
  p_account_type text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to ''
as $$
declare
  v_key text;
  v_ssn text := regexp_replace(p_ssn, '[^0-9]', '', 'g');
  v_routing text := regexp_replace(p_routing, '[^0-9]', '', 'g');
  v_account text := regexp_replace(p_account, '[^0-9]', '', 'g');
  v_bank text := nullif(btrim(p_bank_name), '');
  v_type text := nullif(btrim(p_account_type), '');
  v_fields text[] := '{}';
  v_row galaxy_operations.combined_client_identity;
begin
  if not (select galaxy_operations.can_view_combined_servicing()) then
    raise exception 'Only the owner can save a client''s Social Security or bank details' using errcode = '42501';
  end if;
  if not exists (select 1 from public.combined_policy_archive where policy_number = p_policy_number) then
    raise exception 'Policy % is not on the Combined policy calls list', p_policy_number using errcode = 'P0002';
  end if;

  if p_ssn is not null and p_ssn <> '' then
    if v_ssn !~ '^[0-9]{9}$' or left(v_ssn, 3) in ('000', '666') or substr(v_ssn, 4, 2) = '00' or right(v_ssn, 4) = '0000' then
      raise exception 'Social Security number must be 9 digits (like 123-45-6789)' using errcode = '22023';
    end if;
  end if;
  if p_routing is not null and p_routing <> '' and not galaxy_operations.is_valid_routing_number(v_routing) then
    raise exception 'Routing number must be the 9-digit number on the check, and this one does not check out' using errcode = '22023';
  end if;
  if p_account is not null and p_account <> '' and v_account !~ '^[0-9]{4,17}$' then
    raise exception 'Account number must be 4 to 17 digits' using errcode = '22023';
  end if;
  if v_type is not null and v_type not in ('Checking', 'Savings') then
    raise exception 'Account type must be Checking or Savings' using errcode = '22023';
  end if;
  if v_bank is not null and length(v_bank) > 80 then
    raise exception 'Bank name is too long' using errcode = '22023';
  end if;

  v_key := galaxy_operations.combined_client_identity_key();
  if v_key is null then
    raise exception 'Encryption key is missing; nothing was saved' using errcode = '55000';
  end if;

  insert into galaxy_operations.combined_client_identity (policy_number, updated_by)
  values (p_policy_number, auth.uid())
  on conflict (policy_number) do nothing;

  select * into v_row from galaxy_operations.combined_client_identity where policy_number = p_policy_number for update;

  if p_ssn is not null then
    v_row.ssn_enc := case when p_ssn = '' then null else extensions.pgp_sym_encrypt(v_ssn, v_key) end;
    v_row.ssn_last4 := case when p_ssn = '' then null else right(v_ssn, 4) end;
    v_fields := array_append(v_fields, 'ssn');
  end if;
  if p_routing is not null then
    v_row.routing_enc := case when p_routing = '' then null else extensions.pgp_sym_encrypt(v_routing, v_key) end;
    v_row.routing_last4 := case when p_routing = '' then null else right(v_routing, 4) end;
    v_fields := array_append(v_fields, 'routing');
  end if;
  if p_account is not null then
    v_row.account_enc := case when p_account = '' then null else extensions.pgp_sym_encrypt(v_account, v_key) end;
    v_row.account_last4 := case when p_account = '' then null else right(v_account, 4) end;
    v_fields := array_append(v_fields, 'account');
  end if;
  if p_bank_name is not null then
    v_row.bank_name := v_bank;
    v_fields := array_append(v_fields, 'bank_name');
  end if;
  if p_account_type is not null then
    v_row.account_type := v_type;
    v_fields := array_append(v_fields, 'account_type');
  end if;

  update galaxy_operations.combined_client_identity set
    ssn_enc = v_row.ssn_enc, ssn_last4 = v_row.ssn_last4,
    routing_enc = v_row.routing_enc, routing_last4 = v_row.routing_last4,
    account_enc = v_row.account_enc, account_last4 = v_row.account_last4,
    bank_name = v_row.bank_name, account_type = v_row.account_type,
    updated_at = now(), updated_by = auth.uid()
  where policy_number = p_policy_number;

  if cardinality(v_fields) > 0 then
    insert into galaxy_operations.combined_client_identity_log (policy_number, action, fields, actor)
    values (p_policy_number, 'saved', v_fields, auth.uid());
  end if;

  return jsonb_build_object(
    'saved', v_fields,
    'ssnLast4', v_row.ssn_last4,
    'routingLast4', v_row.routing_last4,
    'accountLast4', v_row.account_last4,
    'bankName', v_row.bank_name,
    'accountType', v_row.account_type
  );
end
$$;
revoke all on function public.combined_client_identity_save(text, text, text, text, text, text) from public, anon;
grant execute on function public.combined_client_identity_save(text, text, text, text, text, text) to authenticated;

-- Full numbers for the owner, logged each time.
create or replace function public.combined_client_identity_reveal(p_policy_number text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to ''
as $$
declare
  v_key text;
  v_row galaxy_operations.combined_client_identity;
begin
  if not (select galaxy_operations.can_view_combined_servicing()) then
    raise exception 'Only the owner can see a client''s Social Security or bank details' using errcode = '42501';
  end if;
  select * into v_row from galaxy_operations.combined_client_identity where policy_number = p_policy_number;
  if not found then
    return jsonb_build_object('onFile', false);
  end if;
  v_key := galaxy_operations.combined_client_identity_key();
  insert into galaxy_operations.combined_client_identity_log (policy_number, action, fields, actor)
  values (p_policy_number, 'viewed', array['ssn', 'routing', 'account'], auth.uid());
  return jsonb_build_object(
    'onFile', true,
    'ssn', case when v_row.ssn_enc is not null then extensions.pgp_sym_decrypt(v_row.ssn_enc, v_key) end,
    'routing', case when v_row.routing_enc is not null then extensions.pgp_sym_decrypt(v_row.routing_enc, v_key) end,
    'account', case when v_row.account_enc is not null then extensions.pgp_sym_decrypt(v_row.account_enc, v_key) end,
    'bankName', v_row.bank_name,
    'accountType', v_row.account_type,
    'updatedAt', v_row.updated_at
  );
end
$$;
revoke all on function public.combined_client_identity_reveal(text) from public, anon;
grant execute on function public.combined_client_identity_reveal(text) to authenticated;

-- Policy details: what Sam saved wins over the old CRM copy; bank line names the bank and type when known.
create or replace function public.combined_service_policy_detail(p_policy_number text)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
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
    'Bank account (Galaxy)', coalesce(
      case when saved.account_last4 is not null then concat_ws(' · ', 'Ending in ' || saved.account_last4,
        nullif(concat_ws(' ', saved.bank_name, lower(saved.account_type)), '')) end,
      identity.bank_last4),
    'Social Security (Galaxy)', coalesce('Ending in ' || saved.ssn_last4, identity.ssn_last4),
    'Recording call ID', recording.call_id,
    'Client recording call ID', client_recording.call_id,
    'Termination date', nullif(btrim(a.details->>'Termination Date'), ''),
    'Recorded on', a.observed_on
  ))
  from policy a
  left join galaxy_operations.combined_client_identity saved on saved.policy_number = a.policy_number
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
$function$;
