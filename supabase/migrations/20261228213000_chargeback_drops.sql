-- Chargeback policyholders can be dropped from Lead Manager.
--
-- Sam 2026-12-28: "charge back leads should be droppable". Until now they were read-only cards.
-- A chargeback policy with a usable phone becomes a pool row (marketing pool, flag `chargeback`)
-- worked out when it is asked for. No table, no copy, nothing to keep in step.
--
-- What does not change: every hold and posting rule. policy_repost_decisions_for, the client holds,
-- do-not-call, resale and pack checks are only read here. A drop without the `chargeback` filter
-- runs exactly as before.
--
-- The four existing functions are edited in place from their live text. Each edit names the exact
-- text it expects and stops the migration if that text is missing. Safe to run again.

create or replace function galaxy_operations.chargeback_name_key(p_name text)
returns text language sql immutable set search_path to ''
as $$ select regexp_replace(regexp_replace(lower(btrim(p_name)), '\s+', ' ', 'g'), '\.$', '') $$;

-- Everyone we could call about a charged-back policy, one row per policy and contact source.
-- phone10 is null when that source has no usable number. name_ok is false when the number is filed
-- under someone other than the insured in the carrier's book (the cards refuse that contact too).
create or replace function galaxy_operations.chargeback_contacts()
returns table(carrier text, policy_number text, policy_key text, chargeback_on date, charged_agent text,
  book_status text, source_rank integer, phone10 text, first_name text, last_name text, email text, dob date,
  product text, monthly_premium numeric, annual_premium numeric, face_amount numeric, policy_date date, name_ok boolean)
language sql stable security definer set search_path to '' rows 100
as $$
  with charged as materialized (
    select c.carrier, btrim(c.policy_number) as policy_number, public.repost_policy_key(c.policy_number) as policy_key,
      max(coalesce(c.chargeback_on, c.first_seen_on)) as chargeback_on,
      (array_agg(c.agent_name order by c.chargeback_on desc nulls last))[1] as agent_name
    from public.carrier_book_chargebacks c
    where c.amount > 0 and nullif(btrim(c.policy_number), '') is not null
    group by 1, 2, 3
  ), book as materialized (
    -- The cards show a policy only when the book has exactly one match. Same rule here.
    select c.carrier, c.policy_number, min(b.client_name) as client_name, min(b.product) as product, min(b.agent_name) as agent_name,
      min(b.status_bucket) as status_bucket, min(b.monthly_premium) as monthly_premium, min(b.annual_premium) as annual_premium,
      min(b.face_amount) as face_amount, min(coalesce(b.effective_on, b.sold_on)) as policy_date
    from charged c join public.carrier_book_policies b on b.carrier = c.carrier and b.policy_number = c.policy_number
    group by 1, 2 having count(*) = 1
  ), contacts as (
    select c.carrier, c.policy_number, 1 as source_rank, public.consumer_phone10(d.client_phone) as phone10, d.client_first_name as first_name,
      d.client_last_name as last_name, null::text as email, d.client_dob as dob, d.product_sold as product,
      d.monthly_premium, d.annual_premium, d.face_amount, d.effective_date::date as policy_date
    from charged c join public.deals d on d.policy_number = c.policy_number
    where d.duplicate_of_deal_id is null and lower(coalesce(d.status, '')) <> 'draft'
    union all
    select c.carrier, c.policy_number, 2, public.consumer_phone10(e.client_phone), e.client_first_name, e.client_last_name, e.client_email,
      e.client_dob, e.product_sold, e.monthly_premium, e.annual_premium, e.face_amount, e.effective_date
    from charged c join public.ethos_book_policies e on e.policy_number = c.policy_number
    union all
    select c.carrier, c.policy_number, 3, public.consumer_phone10(coalesce(l.phone_digits, l.phone_e164)), l.first_name, l.last_name, l.email,
      l.dob, l.policy_product, l.policy_monthly_premium, l.policy_annual_premium, l.policy_face_amount, l.policy_date
    from charged c join public.client_leads l on l.policy_number = c.policy_number
  )
  select c.carrier, c.policy_number, c.policy_key, c.chargeback_on, coalesce(b.agent_name, c.agent_name), b.status_bucket,
    k.source_rank, k.phone10, k.first_name, k.last_name, k.email, nullif(k.dob, date '1900-01-01'),
    coalesce(b.product, k.product), coalesce(b.monthly_premium, k.monthly_premium), coalesce(b.annual_premium, k.annual_premium),
    coalesce(b.face_amount, k.face_amount), coalesce(b.policy_date, k.policy_date),
    -- Same rule as src/lib/policyIdentity.ts: the full name, or the first name with a last initial.
    nullif(btrim(k.first_name), '') is not null and nullif(btrim(k.last_name), '') is not null and (b.client_name is null
      or galaxy_operations.chargeback_name_key(b.client_name) = galaxy_operations.chargeback_name_key(k.first_name || ' ' || k.last_name)
      or (length(btrim(k.first_name)) > 1 and galaxy_operations.chargeback_name_key(b.client_name)
        = galaxy_operations.chargeback_name_key(k.first_name || ' ' || left(btrim(k.last_name), 1))))
  from charged c
  left join book b on b.carrier = c.carrier and b.policy_number = c.policy_number
  left join contacts k on k.carrier = c.carrier and k.policy_number = c.policy_number
$$;

-- One pool row per phone, in the shape of v_lead_pool_candidate_base. current_client here means
-- "still held": live at the carrier, or covered by any existing client hold.
create or replace function galaxy_operations.chargeback_lead_rows()
returns table(source text, lead_id uuid, phone10 text, first_name text, last_name text, email text, state text,
  age integer, tier text, tags text, flags jsonb, lead_age_days integer, under_9mo boolean, true_dnc boolean,
  current_client boolean, needs_review boolean, already_sold boolean, in_bundle boolean)
language sql
stable
security definer
set search_path to ''
rows 50
as $$
  with people as materialized (
    -- One row per phone: the latest chargeback, then the best contact source.
    select distinct on (k.phone10) k.*, k.charged_agent as agent_name
    from galaxy_operations.chargeback_contacts() k
    where k.phone10 is not null and k.name_ok
    order by k.phone10, k.chargeback_on desc, k.source_rank
  ), checked as (
    select p.*, lead.lead_id, coalesce(p.email, lead.email) as best_email,
      coalesce((select upper(a.state) from public.us_area_codes a where a.state = upper(btrim(lead.state)) limit 1),
        (select upper(v.state_of_issue) from public.ethos_live_policies v where v.policy_number = p.policy_number
          and v.state_of_issue ~ '^[A-Za-z]{2}$' order by v.snapshot_on desc limit 1),
        (select upper(a.state) from public.us_area_codes a where a.area_code = left(p.phone10, 3) limit 1)) as best_state,
      exists (select 1 from public.lead_contact_dnc d where d.phone10 = p.phone10)
        or coalesce(pool.dnc, false) or coalesce(lead.dnc, false) as true_dnc,
      -- Still a client: this policy, or any other on the number, is live at the carrier; or an active
      -- agent's client hold (including the seven days after a chargeback) still covers the person.
      exists (select 1 from galaxy_operations.chargeback_contacts() own
          where own.phone10 = p.phone10 and own.book_status in ('active', 'at_risk'))
        or ((coalesce(pool.client, false) or exists (select 1 from public.v_dialer_client_suppression s
              where s.phone10 = p.phone10 and s.verdict = 'suppress'))
            and p.phone10 not in (select r.phone10 from galaxy_operations.lead_pool_released_phones_current r where r.phone10 is not null))
        or p.phone10 in (select h.phone10 from galaxy_operations.lead_pool_held_phones_current h where h.phone10 is not null)
        or public.policy_repost_blocked(p.phone10, p.policy_number, concat_ws(' ', p.first_name, p.last_name), p.dob) as current_client,
      coalesce(pool.review, false) as needs_review,
      exists (select 1 from public.lead_resale_ledger r where r.phone10 = p.phone10) as already_sold,
      exists (select 1 from public.lead_bundle_items i where i.phone10 = p.phone10 and i.removed_at is null) as in_bundle
    from people p
    left join lateral (
      -- Any record on the number can carry a do-not-call. Only the same person's record lends its details.
      select bool_or(coalesce(l.dnc, false)) as dnc,
        (array_agg(l.id order by l.created_at desc) filter (where same.person))[1] as lead_id,
        (array_agg(l.email order by l.created_at desc) filter (where same.person and l.email is not null))[1] as email,
        (array_agg(l.state order by l.created_at desc) filter (where same.person and l.state is not null))[1] as state
      from public.client_leads l
      cross join lateral (select galaxy_operations.chargeback_name_key(l.first_name || ' ' || l.last_name)
        = galaxy_operations.chargeback_name_key(p.first_name || ' ' || p.last_name) as person) same
      where l.phone_digits in (p.phone10, '1' || p.phone10)
    ) lead on true
    left join lateral (
      select bool_or(coalesce(m.flags @> '{"true_dnc":true}', false) or (m.dnc and not coalesce(m.flags @> '{"current_client":true}', false))) as dnc,
        bool_or(coalesce(m.flags @> '{"current_client":true}', false)) as client,
        bool_or(galaxy_operations.import_review_active(m.source, m.lead_id, m.phone10, m.flags)) as review
      from public.mat_lead_pool m where m.phone10 = p.phone10
    ) pool on true
  )
  select 'marketing', c.lead_id, c.phone10, c.first_name, c.last_name, c.best_email, c.best_state,
    extract(year from age(c.dob))::integer, 'A', 'chargeback',
    jsonb_strip_nulls(jsonb_build_object('chargeback', true, 'pos_inventory', true, 'source_type', 'pos', 'policyholder', true,
      'chargeback_on', c.chargeback_on, 'policy_carrier', c.carrier, 'policy_number', c.policy_number, 'policy_product', c.product,
      'policy_monthly_premium', c.monthly_premium, 'policy_annual_premium', c.annual_premium,
      'policy_face_amount', c.face_amount, 'policy_date', c.policy_date, 'original_producer', c.agent_name)),
    greatest(0, (now() at time zone 'America/Phoenix')::date - c.chargeback_on),
    greatest(0, (now() at time zone 'America/Phoenix')::date - c.chargeback_on) < 274,
    c.true_dnc, c.current_client, c.needs_review, c.already_sold, c.in_bundle
  from checked c
$$;

-- The phones a policyholder drop looks at: the chargeback list when that filter is on, else POS as before.
create or replace function galaxy_operations.policyholder_drop_phones(p_filters jsonb)
returns text[]
language plpgsql stable set search_path to ''
as $$
begin
  if coalesce(p_filters->'require_flags' ? 'chargeback', false) then
    return array(select distinct k.phone10 from galaxy_operations.chargeback_contacts() k where k.phone10 is not null and k.name_ok);
  end if;
  return galaxy_operations.pos_drop_phones();
end $$;

-- Why each charged-back policy can or cannot be dropped, for the cards. No phone, name or money leaves here.
create or replace function public.lead_chargeback_status()
returns table(carrier text, policy_number text, status text)
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
begin
  if not coalesce(public.can_view_sold_calls(), false) then
    raise exception 'Only lead administrators can see chargeback leads.' using errcode = '42501';
  end if;
  return query
  with contacts as materialized (
    select * from galaxy_operations.chargeback_contacts()
  ), policies as (
    select distinct on (k.carrier, k.policy_number) k.*
    from contacts k
    order by k.carrier, k.policy_number, (k.phone10 is not null and k.name_ok) desc, (k.phone10 is not null) desc, k.source_rank
  ), pool as materialized (
    select * from galaxy_operations.chargeback_lead_rows()
  ), joined as (
    select p.*, r.true_dnc, r.in_bundle, r.already_sold, r.needs_review, r.current_client,
      ((p.chargeback_on + 1)::timestamp at time zone 'America/Phoenix') > now() - interval '168 hours' as recent
    from policies p left join pool r on p.name_ok and r.phone10 = p.phone10
  )
  select j.carrier, j.policy_number, case
    when j.phone10 is null then 'no_phone'
    when not j.name_ok then 'name_mismatch'
    when j.true_dnc then 'dnc'
    when j.in_bundle then 'in_pack'
    when j.already_sold then 'resold'
    when j.needs_review then 'review'
    when not j.current_client then 'ready'
    when j.book_status in ('active', 'at_risk') or hold.other_policy then 'live_policy'
    when j.recent then 'recent'
    when hold.other_agent then 'other_agent'
    when not coalesce(hold.any_hold, false) then 'live_policy'
    else 'held' end
  from joined j
  left join lateral (
    select count(*) > 0 as any_hold,
      -- A hold from a policy that was not charged back and is not known to have ended.
      bool_or(not exists (select 1 from contacts own where own.phone10 = j.phone10 and own.policy_key = h.policy_key)
        and not exists (select 1 from public.carrier_book_policies b where public.repost_policy_key(b.policy_number) = h.policy_key
          and b.status_bucket in ('lapsed', 'not_taken'))
        and not exists (select 1 from public.deals d where d.id = h.deal_id
          and d.policy_status_standard in ('Lapsed', 'Declined', 'Withdrawn', 'Not Taken', 'Cancelled'))) as other_policy,
      -- The deal is credited to one agent and the carrier charged another, so the hold never lifts by itself.
      bool_or(h.source_name = 'deals' and h.policy_key = j.policy_key and exists (
        select 1 from public.carrier_book_chargebacks c join public.agents a on a.id = c.agent_id
        where c.carrier = j.carrier and btrim(c.policy_number) = j.policy_number
          and coalesce(a.canonical_agent_id, a.id) is distinct from h.owner_id)) as other_agent
    from public.policy_repost_holds_for(j.phone10, j.policy_key,
      public.fn_carrier_name_key(concat_ws(' ', j.first_name, j.last_name)), j.dob, false) h
    where j.current_client
  ) hold on true;
end $$;

-- What the agent sees on a dropped chargeback lead. Empty for every other lead.
create or replace function galaxy_operations.chargeback_lead_facts(p_attrs jsonb, p_opened boolean)
returns jsonb
language sql stable set search_path to ''
as $$
  select case when p_attrs @> '{"chargeback":true}' then jsonb_strip_nulls(jsonb_build_object(
    'chargeback', true, 'chargeback_on', p_attrs->'chargeback_on',
    'pos_source', public.mask_lead_phone_text(p_attrs->>'policy_carrier'),
    'policy_carrier', public.mask_lead_phone_text(p_attrs->>'policy_carrier'),
    'policy_product', public.mask_lead_phone_text(p_attrs->>'policy_product'),
    'policy_monthly_premium', p_attrs->'policy_monthly_premium', 'policy_annual_premium', p_attrs->'policy_annual_premium',
    'policy_face_amount', p_attrs->'policy_face_amount', 'policy_date', p_attrs->'policy_date',
    'sort_policy_date', p_attrs->'policy_date',
    'sort_policy_monthly', coalesce((p_attrs->>'policy_monthly_premium')::numeric, (p_attrs->>'policy_annual_premium')::numeric / 12.0),
    'pos_policy_age', case
      when (p_attrs->>'policy_date')::date is null or (p_attrs->>'policy_date')::date > (now() at time zone 'America/Phoenix')::date then 'unknown'
      when (p_attrs->>'policy_date')::date + interval '9 months' <= (now() at time zone 'America/Phoenix')::date then '9mo_plus'
      else 'under_9mo' end,
    'policy_number', case when p_opened then public.mask_lead_phone_text(p_attrs->>'policy_number') end,
    'policy_original_agent', case when p_opened then public.mask_lead_phone_text(p_attrs->>'original_producer') end))
  else '{}'::jsonb end
$$;

-- The same facts for the opened lead's Policyholder details.
create or replace function galaxy_operations.chargeback_lead_detail(p_item uuid, p_payload jsonb)
returns jsonb
language sql stable set search_path to ''
as $$
  select coalesce((
    select jsonb_set(coalesce(p_payload, '{}'::jsonb), '{detail}', coalesce(p_payload->'detail', '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'chargeback_date', i.attrs->'chargeback_on', 'existing_policy_carrier', i.attrs->'policy_carrier',
      'existing_policy_number', i.attrs->'policy_number', 'existing_policy_product', i.attrs->'policy_product',
      'existing_policy_date', i.attrs->'policy_date', 'existing_policy_monthly_premium', i.attrs->'policy_monthly_premium',
      'existing_policy_annual_premium', i.attrs->'policy_annual_premium', 'existing_policy_face_amount', i.attrs->'policy_face_amount',
      'original_agent', i.attrs->'original_producer')))
    from public.lead_bundle_items i where i.id = p_item and i.attrs @> '{"chargeback":true}'), p_payload)
$$;

revoke all on function galaxy_operations.chargeback_name_key(text), galaxy_operations.chargeback_contacts(),
  galaxy_operations.chargeback_lead_rows(), galaxy_operations.policyholder_drop_phones(jsonb),
  galaxy_operations.chargeback_lead_facts(jsonb, boolean), galaxy_operations.chargeback_lead_detail(uuid, jsonb)
  from public, anon, authenticated;
revoke all on function public.lead_chargeback_status() from public, anon;
grant execute on function public.lead_chargeback_status() to authenticated, service_role;

do $patch$
declare
  edit record;
  body text;
  hits integer;
begin
  for edit in select * from (values
    -- Filter off: both legs read the pool exactly as before (the added test is on the arguments only).
    ('lead_pool_candidates_for_phones(text,jsonb,text[])', 1,
      $a$  where s.source=p_source and s.phone10 = any(p_phone10)
$a$,
      $b$  where not coalesce((p_filters->'require_flags') ? 'chargeback',false) and s.source=p_source and s.phone10 = any(p_phone10)
$b$),
    ('lead_pool_candidates_for_phones(text,jsonb,text[])', 1,
      $a$  where p_phone10 is null and s.source=p_source
    and public.lead_pool_static_filter_matches(s.state,s.age,s.tier,s.lead_age_days,coalesce(p_filters,'{}'))
$a$,
      $b$  where not coalesce((p_filters->'require_flags') ? 'chargeback',false) and p_phone10 is null and s.source=p_source
    and public.lead_pool_static_filter_matches(s.state,s.age,s.tier,s.lead_age_days,coalesce(p_filters,'{}'))
  union all
  -- Chargeback policyholders: worked out on demand, only when that filter is on.
  select s.source,s.lead_id,s.phone10,s.first_name,s.last_name,s.email,s.state,s.age,s.tier,s.tags,s.flags,s.lead_age_days,
    s.under_9mo,s.true_dnc,s.current_client,s.needs_review,s.already_sold,s.in_bundle
  from galaxy_operations.chargeback_lead_rows() s
  where coalesce((p_filters->'require_flags') ? 'chargeback',false) and p_source='marketing'
    and (p_phone10 is null or s.phone10 = any(p_phone10))
    and public.lead_pool_static_filter_matches(s.state,s.age,s.tier,s.lead_age_days,coalesce(p_filters,'{}'))
$b$),
    ('lead_pool_assign(text,jsonb,integer,uuid,text,text)', 1,
      $a$coalesce(p_filters->'require_flags' ? 'pos_inventory',false)$a$,
      $b$coalesce(p_filters->'require_flags' ?| array['pos_inventory','chargeback'],false)$b$),
    ('lead_pool_assign(text,jsonb,integer,uuid,text,text)', 2,
      $a$galaxy_operations.pos_drop_phones()$a$, $b$galaxy_operations.policyholder_drop_phones(p_filters)$b$),
    ('lead_pool_counts(text,jsonb)', 1,
      $a$coalesce(p_filters->'require_flags' ? 'pos_inventory',false)$a$,
      $b$coalesce(p_filters->'require_flags' ?| array['pos_inventory','chargeback'],false)$b$),
    ('lead_pool_counts(text,jsonb)', 1,
      $a$galaxy_operations.pos_drop_phones()$a$, $b$galaxy_operations.policyholder_drop_phones(p_filters)$b$),
    ('my_lead_bundles()', 1,
      $a$     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ), r.attempts$a$,
      $b$     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ) || galaxy_operations.chargeback_lead_facts(r.attrs, opened.item_id is not null), r.attempts$b$),
    ('my_lead_detail(uuid)', 1,
      $a$then public.my_lead_detail_raw(p_item)$a$,
      $b$then galaxy_operations.chargeback_lead_detail(p_item, public.my_lead_detail_raw(p_item))$b$),
    ('my_lead_detail(uuid)', 1,
      $a$'original_agent','loan_amount'$a$, $b$'original_agent','chargeback_date','loan_amount'$b$)
  ) t(sig, expected, anchor, replacement)
  loop
    body := pg_get_functiondef(('public.' || edit.sig)::regprocedure);
    if strpos(body, edit.replacement) > 0 then continue; end if;
    hits := (length(body) - length(replace(body, edit.anchor, ''))) / length(edit.anchor);
    if hits <> edit.expected then
      raise exception 'Chargeback drops: expected % place(s) to edit in %, found %. Text: %', edit.expected, edit.sig, hits, edit.anchor;
    end if;
    execute replace(body, edit.anchor, edit.replacement);
  end loop;
end $patch$;
