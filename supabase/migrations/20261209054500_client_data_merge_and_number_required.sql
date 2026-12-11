-- Carrier records: merge on client details, retire Ayro, require a number on every post.
--
-- Why
--   * Ethos lists the insured as "First L". The full-name match rungs never fire for it, so a deal
--     whose typed number was off by a digit stayed unlinked: missing from the agent's policy tab,
--     missing from the issued / paid / placement card, and sometimes counted twice in production.
--   * A site deal posted under the issuing company's name and listed by the feed under "Ethos" was
--     counted twice even after the two were linked, because the dedupe also compared carrier names.
--   * Ayro is no longer used. Seven of its rows still counted next to the site's own post of the
--     same policy number.
--   * The post form offered "Pending policy number". Six deals went in with no number in two days.
--
-- What
-- 1. fn_require_deal_policy_number(): a site deal cannot go live without a number. Deals that were
--    already live without one keep working until the number is added.
-- 2. carrier_book_match_client_data(): a new match rung on client details, after the number and
--    full-name rungs. Pass 1 is premium to the dollar, ten days, first three letters of the first
--    name. Pass 2 is first name, last initial and ten days, plus one of: same writing code, two
--    days, premium within 10%. A pair is used only when it is the single candidate both ways.
-- 3. carrier_book_apply_client_matches() + deal_policy_number_merges: the carrier's number is
--    written onto the matched deal, with the old number kept. A refused write is recorded, not raised.
-- 4. carrier_book_reconcile(): runs 2 and 3, and retires an outside-book production row whose policy
--    number a site deal already carries.
-- 5. v_unlogged_carrier_book: a carrier row linked to a counted site deal is not a second sale,
--    whatever carrier name the post used.
-- 6. carrier_coverage_rows() / owner_carrier_coverage(): Ayro is gone from the reasons and the
--    payload; the payload reports how many deals were merged.
-- 7. production_policy_cohort(): the evidence card accepts a client-details link.

-- 1. A number on every post ---------------------------------------------------------------------
create or replace function public.fn_require_deal_policy_number()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if coalesce(new.source::text, '') not in ('apex_native', 'apex')
     or lower(coalesce(new.status, '')) = 'draft'
     or new.duplicate_of_deal_id is not null
     or public.fn_normalize_policy_number(new.policy_number) <> '' then
    return new;
  end if;
  -- A deal that was already live without a number (posted before this rule) can still be worked.
  if tg_op = 'UPDATE'
     and coalesce(old.source::text, '') in ('apex_native', 'apex')
     and lower(coalesce(old.status, '')) <> 'draft'
     and old.duplicate_of_deal_id is null
     and public.fn_normalize_policy_number(old.policy_number) = '' then
    return new;
  end if;
  raise exception 'A policy or application number is required to post a deal. Copy it from the carrier, then post again.'
    using errcode = '22023';
end
$function$;
revoke all on function public.fn_require_deal_policy_number() from public, anon, authenticated;

drop trigger if exists trg_require_deal_policy_number on public.deals;
create trigger trg_require_deal_policy_number
  before insert or update of policy_number, status, source, duplicate_of_deal_id on public.deals
  for each row execute function public.fn_require_deal_policy_number();

-- 2. Match on client details --------------------------------------------------------------------
create or replace function public.carrier_book_match_client_data()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  n integer := 0;
  m integer;
begin
  -- Pass 1: the same premium to the dollar, within ten days, same first three letters.
  with open_deals as (
    select d.id, lower(btrim(coalesce(d.client_first_name, ''))) as first_name, d.annual_premium,
           (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date as posted_on
      from public.deals d
     where d.source::text = 'apex_native' and d.duplicate_of_deal_id is null
       and lower(coalesce(d.status, '')) not in ('draft', 'duplicate')
       and not exists (select 1 from public.carrier_book_policies q where q.site_deal_id = d.id)
  ), cand as (
    select p.carrier, p.policy_key, o.id as deal_id,
           count(*) over (partition by p.carrier, p.policy_key) as per_row,
           count(*) over (partition by o.id) as per_deal
      from open_deals o
      join public.carrier_book_policies p
        on p.site_deal_id is null and p.site_match is null
       and o.annual_premium is not null and p.annual_premium is not null
       and abs(p.annual_premium - o.annual_premium) <= 1
       and abs(coalesce(p.sold_on, p.effective_on) - o.posted_on) <= 10
       and length(o.first_name) >= 3
       and left(lower(btrim(p.client_name)), 3) = left(o.first_name, 3)
  )
  update public.carrier_book_policies p set site_deal_id = c.deal_id, site_match = 'client_data'
    from cand c
   where c.per_row = 1 and c.per_deal = 1 and p.carrier = c.carrier and p.policy_key = c.policy_key;
  get diagnostics m = row_count;
  n := n + m;

  -- Pass 2: first name, last initial and ten days, same carrier, plus one more thing that agrees.
  with open_deals as (
    select d.id, coalesce(a.canonical_agent_id, a.id) as seller,
           lower(btrim(coalesce(d.client_first_name, ''))) as first_name,
           lower(btrim(coalesce(d.client_last_name, ''))) as last_name,
           case when lower(coalesce(c.name, '')) ~ '(combined|chubb)' then 'combined'
                else lower(btrim(coalesce(c.name, ''))) end as carrier_key,
           public.fn_carrier_pn_key(d.policy_number) as typed_key, d.annual_premium,
           (coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date as posted_on
      from public.deals d
      join public.agents a on a.id = d.agent_id
      left join public.carriers c on c.id = d.carrier_id
     where d.source::text = 'apex_native' and d.duplicate_of_deal_id is null
       and lower(coalesce(d.status, '')) not in ('draft', 'duplicate')
       and not exists (select 1 from public.carrier_book_policies q where q.site_deal_id = d.id)
  ), cand as (
    select p.carrier, p.policy_key, o.id as deal_id,
           count(*) over (partition by p.carrier, p.policy_key) as per_row,
           count(*) over (partition by o.id) as per_deal
      from open_deals o
      join public.carrier_book_policies p
        on p.site_deal_id is null and p.site_match is null
       and (case when p.carrier = 'Chubb' then 'combined' else lower(p.carrier) end) = o.carrier_key
       and abs(coalesce(p.sold_on, p.effective_on) - o.posted_on) <= 10
       and o.first_name <> '' and o.last_name <> ''
       and position(' ' in btrim(p.client_name)) > 0
       and lower(split_part(btrim(p.client_name), ' ', 1)) = split_part(o.first_name, ' ', 1)
       and left(lower(regexp_replace(btrim(p.client_name), '^.*\s', '')), 1) = left(o.last_name, 1)
      left join public.agents w on w.id = p.agent_id
     where
       -- A complete, different number on the post points at a different policy, not a typo.
       not (o.typed_key is not null and o.typed_key is distinct from p.policy_key
            and left(o.typed_key, 8) is distinct from left(p.policy_key, 8)
            and ((o.carrier_key = 'ethos' and o.typed_key ~ '^[a-z]{2}[0-9]{10}$')
              or (o.carrier_key = 'combined' and o.typed_key ~ '^[0-9]gg[0-9]{5}$')))
       and (coalesce(w.canonical_agent_id, w.id) = o.seller
            or abs(coalesce(p.sold_on, p.effective_on) - o.posted_on) <= 2
            or (o.annual_premium > 0 and p.annual_premium > 0
                and abs(p.annual_premium - o.annual_premium) <= o.annual_premium * 0.10))
  )
  update public.carrier_book_policies p set site_deal_id = c.deal_id, site_match = 'client_data'
    from cand c
   where c.per_row = 1 and c.per_deal = 1 and p.carrier = c.carrier and p.policy_key = c.policy_key;
  get diagnostics m = row_count;
  return n + m;
end
$function$;
revoke all on function public.carrier_book_match_client_data() from public, anon, authenticated;
grant execute on function public.carrier_book_match_client_data() to service_role;

-- 3. The carrier's number goes onto the matched deal ---------------------------------------------
create table if not exists public.deal_policy_number_merges (
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.deals(id) on delete cascade,
  carrier text not null,
  policy_key text not null,
  old_number text,
  new_number text not null,
  outcome text not null check (outcome in ('filled', 'corrected', 'blocked')),
  detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (deal_id, carrier, policy_key)
);
alter table public.deal_policy_number_merges enable row level security;
revoke all on public.deal_policy_number_merges from public, anon, authenticated;
grant select on public.deal_policy_number_merges to authenticated;
drop policy if exists "Admins read policy number merges" on public.deal_policy_number_merges;
create policy "Admins read policy number merges" on public.deal_policy_number_merges
  for select to authenticated using (public.has_role((select auth.uid()), 'admin'::public.app_role));

create or replace function public.carrier_book_apply_client_matches()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  r record;
  n integer := 0;
  v_outcome text;
  v_detail text;
begin
  for r in
    select p.carrier, p.policy_key, p.policy_number as book_number, d.id as deal_id, d.policy_number as typed
      from public.carrier_book_policies p
      join public.deals d on d.id = p.site_deal_id
     where p.site_match = 'client_data'
       and public.fn_policy_number_grade(p.policy_number) = 'ok'
       and public.fn_carrier_pn_key(d.policy_number) is distinct from p.policy_key
       and not exists (select 1 from public.deal_policy_number_merges k
                        where k.deal_id = d.id and k.carrier = p.carrier and k.policy_key = p.policy_key
                          and k.outcome = 'blocked' and k.updated_at > now() - interval '20 hours')
  loop
    v_detail := null;
    v_outcome := case when public.fn_normalize_policy_number(r.typed) = '' then 'filled' else 'corrected' end;
    if exists (select 1 from public.deals o
                where o.id <> r.deal_id and o.duplicate_of_deal_id is null
                  and lower(coalesce(o.status, '')) not in ('draft', 'duplicate')
                  and public.fn_carrier_pn_key(o.policy_number) = r.policy_key) then
      v_outcome := 'blocked';
      v_detail := 'Another deal already carries this number.';
    else
      begin
        update public.deals set policy_number = r.book_number where id = r.deal_id;
        n := n + 1;
      exception when others then
        -- The deal's own guards decide. A refusal leaves the link in place and the typed number alone.
        v_outcome := 'blocked';
        v_detail := left(sqlerrm, 300);
      end;
    end if;
    insert into public.deal_policy_number_merges as k
      (deal_id, carrier, policy_key, old_number, new_number, outcome, detail)
    values (r.deal_id, r.carrier, r.policy_key, nullif(btrim(coalesce(r.typed, '')), ''), r.book_number, v_outcome, v_detail)
    on conflict (deal_id, carrier, policy_key) do update
      set outcome = excluded.outcome, detail = excluded.detail, new_number = excluded.new_number,
          old_number = coalesce(k.old_number, excluded.old_number), updated_at = now();
  end loop;
  return n;
end
$function$;
revoke all on function public.carrier_book_apply_client_matches() from public, anon, authenticated;
grant execute on function public.carrier_book_apply_client_matches() to service_role;

-- 4. Reconcile runs the new rung, the number merge and the outside-row retirement -----------------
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
           order by public.fn_carrier_pn_key(policy_number), (source::text = 'apex_native') desc, created_at) d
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

-- 5. A linked carrier row is not a second sale, whatever carrier name the post used ---------------
set search_path = public, extensions;
create or replace view public.v_unlogged_carrier_book with (security_barrier = true) as
 WITH feed AS (
         SELECT (((('external-deal:carrier_'::text || lower(p_1.carrier)) || ':'::text) || p_1.carrier) || ':'::text) || p_1.policy_key AS row_key,
            p_1.site_deal_id,
            p_1.policy_key,
                CASE
                    WHEN p_1.carrier = 'Chubb'::text THEN 'Combined'::text
                    ELSE p_1.carrier
                END AS carrier,
            p_1.agent_id,
            p_1.agent_name,
            p_1.client_name,
            p_1.product,
            p_1.policy_number,
            p_1.annual_premium,
            COALESCE(p_1.sold_on, p_1.effective_on) AS posted_date,
            p_1.effective_on AS effective_date,
            p_1.status_bucket,
            p_1.updated_at AS synced_at,
            0 AS priority
           FROM carrier_book_policies p_1
          WHERE p_1.status_bucket <> ALL (ARRAY['started'::text, 'quote'::text])
        UNION ALL
         SELECT 'external-deal:carrier_legacy:'::text || p_1.id::text,
            p_1.matched_deal_id,
            fn_carrier_pn_key(p_1.policy_number) AS fn_carrier_pn_key,
            p_1.carrier_name,
            p_1.agent_id,
            p_1.agent_raw,
            NULLIF(btrim(concat_ws(' '::text, p_1.client_first_name, p_1.client_last_name)), ''::text) AS "nullif",
            NULL::text AS text,
            p_1.policy_number,
            p_1.annual_premium,
            p_1.effective_date,
            p_1.effective_date,
                CASE lower(btrim(p_1.policy_status))
                    WHEN 'active'::text THEN 'active'::text
                    WHEN 'approved'::text THEN 'active'::text
                    WHEN 'issued'::text THEN 'active'::text
                    WHEN 'in force'::text THEN 'active'::text
                    WHEN 'in-force'::text THEN 'active'::text
                    WHEN 'in review'::text THEN 'pending'::text
                    WHEN 'submitted'::text THEN 'pending'::text
                    WHEN 'pending'::text THEN 'pending'::text
                    WHEN 'underwriting'::text THEN 'pending'::text
                    WHEN 'issued not paid'::text THEN 'pending'::text
                    WHEN 'lapse pending'::text THEN 'at_risk'::text
                    WHEN 'lapsed'::text THEN 'lapsed'::text
                    WHEN 'declined'::text THEN 'declined'::text
                    WHEN 'not taken'::text THEN 'not_taken'::text
                    WHEN 'withdrawn'::text THEN 'withdrawn'::text
                    WHEN 'cancelled'::text THEN 'withdrawn'::text
                    ELSE 'unknown'::text
                END AS "case",
            p_1.updated_at,
            1
           FROM carrier_policies p_1
          WHERE fn_carrier_pn_key(p_1.policy_number) IS NOT NULL AND NULLIF(btrim(p_1.carrier_name), ''::text) IS NOT NULL AND (lower(btrim(COALESCE(p_1.policy_status, ''::text))) <> ALL (ARRAY['started'::text, 'quote'::text, 'draft'::text]))
        ), normalized AS (
         SELECT f.row_key,
            f.site_deal_id,
            f.policy_key,
            f.carrier,
            f.agent_id,
            f.agent_name,
            f.client_name,
            f.product,
            f.policy_number,
            f.annual_premium,
            f.posted_date,
            f.effective_date,
            f.status_bucket,
            f.synced_at,
            f.priority,
                CASE lower(btrim(f.carrier))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(f.carrier))
                END AS carrier_key
           FROM feed f
        ), policy AS (
         SELECT DISTINCT ON (f.carrier_key, f.policy_key) f.row_key,
            f.site_deal_id,
            f.policy_key,
            f.carrier,
            f.agent_id,
            f.agent_name,
            f.client_name,
            f.product,
            f.policy_number,
            f.annual_premium,
            f.posted_date,
            f.effective_date,
            f.status_bucket,
            f.synced_at,
            f.priority,
            f.carrier_key
           FROM normalized f
          ORDER BY f.carrier_key, f.policy_key, f.priority, f.synced_at DESC, f.row_key
        ), native_keys AS MATERIALIZED (
         SELECT d.id AS site_deal_id,
            fn_carrier_pn_key(d.policy_number) AS policy_key,
                CASE lower(btrim(c.name))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(c.name))
                END AS carrier_key,
            lower(COALESCE(d.status, ''::text)) <> ALL (ARRAY['lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text]) AS written
           FROM deals d
             JOIN carriers c ON c.id = d.carrier_id
          WHERE d.source::text = 'apex_native'::text AND d.agent_id IS NOT NULL AND d.annual_premium IS NOT NULL AND NOT fn_agent_is_roster_excluded(d.agent_id) AND lower(COALESCE(d.status, ''::text)) <> 'draft'::text AND ((lower(COALESCE(d.status, ''::text)) = ANY (ARRAY['lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) OR NOT (EXISTS ( SELECT 1
                   FROM v_carrier_dead_site_deals dead
                  WHERE dead.deal_id = d.id)))
        )
 SELECT p.row_key,
    'carrier_book'::text AS origin,
    p.agent_id,
    COALESCE(a.display_name, NULLIF(btrim(p.agent_name), ''::text), 'Unassigned'::text) AS agent_name,
    p.client_name,
    p.carrier,
    p.product,
    p.policy_number,
        CASE
            WHEN p.annual_premium > 0::numeric THEN p.annual_premium
            ELSE NULL::numeric
        END AS annual_premium,
    p.posted_date,
    p.effective_date,
        CASE p.status_bucket
            WHEN 'claim'::text THEN 'active'::text
            WHEN 'pending'::text THEN 'submitted'::text
            WHEN 'at_risk'::text THEN 'lapse_pending'::text
            ELSE p.status_bucket
        END AS status,
    p.synced_at,
    p.status_bucket,
    COALESCE(fn_carrier_bucket_written(p.status_bucket) AND p.posted_date IS NOT NULL, false) AS counts_as_written
   FROM policy p
     LEFT JOIN agents a ON a.id = p.agent_id
  WHERE ((CURRENT_USER <> ALL (ARRAY['anon'::name, 'authenticated'::name])) OR ( SELECT api_is_full_reader() AS api_is_full_reader) OR p.agent_id IS NOT NULL AND production_can_read_agent(p.agent_id)) AND (p.agent_id IS NULL OR NOT fn_agent_is_roster_excluded(p.agent_id)) AND NOT (EXISTS ( SELECT 1
           FROM native_keys n
          WHERE n.site_deal_id = p.site_deal_id AND n.written = COALESCE(fn_carrier_bucket_written(p.status_bucket), false))) AND NOT (EXISTS ( SELECT 1
           FROM native_keys n
          WHERE n.carrier_key = p.carrier_key AND n.policy_key = p.policy_key AND n.written = COALESCE(fn_carrier_bucket_written(p.status_bucket), false))) AND NOT (EXISTS ( SELECT 1
           FROM v_agentlink_book_scoped b
          WHERE
                CASE lower(btrim(b.carrier))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(b.carrier))
                END = p.carrier_key AND fn_carrier_pn_key(b.policy_number) = p.policy_key AND (b.agent_id IS NOT NULL OR fn_book_agent_name_known(b.agent_name)) AND (b.is_dead IS NOT TRUE OR NOT COALESCE(fn_carrier_bucket_written(p.status_bucket), false)))) AND NOT (EXISTS ( SELECT 1
           FROM production_external_deals e
          WHERE (e.source <> ALL (ARRAY['carrier_ethos'::text, 'carrier_chubb'::text])) AND
                CASE lower(btrim(e.carrier))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(e.carrier))
                END = p.carrier_key AND fn_carrier_pn_key(e.policy_number) = p.policy_key AND (lower(COALESCE(e.status, ''::text)) <> ALL (ARRAY['duplicate'::text, 'lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT fn_agent_is_roster_excluded(e.agent_id)));
reset search_path;

-- 6. Ayro is gone from the tracker; the payload reports merges ------------------------------------
CREATE OR REPLACE FUNCTION public.carrier_coverage_rows(p_days integer DEFAULT 60, p_agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date, annual_premium numeric, state text, reason text, written_under text, other_poster text, carrier_number text, bucket text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with today as (select (now() at time zone 'America/Phoenix')::date as d),
  native as (
    select d.id, coalesce(a.canonical_agent_id, a.id) as agent_id,
           coalesce(ca.display_name, a.display_name) as agent_name,
           nullif(btrim(coalesce(d.client_first_name, '') || ' ' || coalesce(d.client_last_name, '')), '') as client,
           d.client_first_name, c.name as carrier, d.policy_number, d.annual_premium,
           (d.posted_at at time zone 'America/Phoenix')::date as posted_on
      from public.deals d
      join public.agents a on a.id = d.agent_id
      left join public.agents ca on ca.id = a.canonical_agent_id
      left join public.carriers c on c.id = d.carrier_id
     where d.source::text = 'apex_native' and d.posted_at is not null and d.posted_at <= now()
       and lower(coalesce(d.status, '')) not in ('draft', 'duplicate')
       and (d.posted_at at time zone 'America/Phoenix')::date
             >= (select t.d from today t) - greatest(1, least(coalesce(p_days, 60), 400))
       and (p_agent is null or coalesce(a.canonical_agent_id, a.id) = p_agent)
  ), linked as (
    select n.*, l.book_carrier is not null as is_linked, l.book_number, l.status_bucket, l.writer_id, l.writer_name
      from native n
      left join lateral (
        select p.carrier as book_carrier, p.policy_number as book_number, p.status_bucket,
               coalesce(w.canonical_agent_id, w.id) as writer_id,
               coalesce(wc.display_name, w.display_name, p.agent_name) as writer_name
          from public.carrier_book_policies p
          left join public.agents w on w.id = p.agent_id
          left join public.agents wc on wc.id = w.canonical_agent_id
         where p.site_deal_id = n.id
         order by (coalesce(w.canonical_agent_id, w.id) = n.agent_id) desc nulls last, p.last_seen_on desc nulls last
         limit 1
      ) l on true
  ), hinted as (
    -- A deal the carrier does not list under its typed number may still be there under another
    -- number: same premium to the dollar, same week, same first name.
    select k.*, h.hint_number, h.hint_writer, h.hint_writer_id, h.other_poster,
           exists (select 1 from public.carrier_book_policies p join public.agents w on w.id = p.agent_id
                    where coalesce(w.canonical_agent_id, w.id) = k.agent_id) as has_code
      from linked k
      left join lateral (
        select p.policy_number as hint_number, coalesce(w.display_name, p.agent_name) as hint_writer,
               coalesce(w.canonical_agent_id, w.id) as hint_writer_id,
               (select coalesce(oa.display_name, 'another agent')
                  from public.deals od join public.agents oa on oa.id = od.agent_id
                 where od.id = p.site_deal_id) as other_poster
          from public.carrier_book_policies p
          left join public.agents w on w.id = p.agent_id
         where not k.is_linked
           and k.annual_premium is not null and p.annual_premium is not null
           and abs(p.annual_premium - k.annual_premium) <= 1
           and abs(coalesce(p.sold_on, p.effective_on) - k.posted_on) <= 10
           and length(btrim(coalesce(k.client_first_name, ''))) >= 3
           and left(lower(btrim(p.client_name)), 3) = left(lower(btrim(k.client_first_name)), 3)
           and p.site_deal_id is distinct from k.id
         order by abs(coalesce(p.sold_on, p.effective_on) - k.posted_on), p.policy_number
         limit 1
      ) h on true
  )
  select h.id, h.agent_id, h.agent_name, h.client, h.carrier, h.policy_number, h.posted_on, h.annual_premium,
    case when h.is_linked and h.writer_id = h.agent_id then 'on_file'
         when h.is_linked then 'other_code'
         when lower(coalesce(h.carrier, '')) !~ '(ethos|combined|chubb)' then 'no_feed'
         else 'missing' end as state,
    case when h.is_linked then null
         when lower(coalesce(h.carrier, '')) !~ '(ethos|combined|chubb)' then 'no_feed'
         when h.hint_number is not null and h.other_poster is not null then 'same_sale_other_post'
         when h.hint_number is not null and h.hint_writer_id = h.agent_id then 'number_mistyped'
         when h.hint_number is not null then 'match_other_code'
         when public.fn_policy_number_grade(h.policy_number) <> 'ok' then 'no_policy_number'
         -- An agent with no code of their own in the carrier book will not show up on the next read,
         -- so "too new" would be the wrong answer for them.
         when not h.has_code then 'no_writing_code'
         when h.posted_on >= (select t.d from today t) - 2 then 'too_new'
         else 'not_listed' end as reason,
    case when h.is_linked and h.writer_id is distinct from h.agent_id then h.writer_name
         when not h.is_linked then h.hint_writer end as written_under,
    case when not h.is_linked then h.other_poster end as other_poster,
    case when h.is_linked then h.book_number else h.hint_number end as carrier_number,
    h.status_bucket
  from hinted h
$function$;

CREATE OR REPLACE FUNCTION public.owner_carrier_coverage(p_days integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_days integer := greatest(7, least(coalesce(p_days, 60), 365));
  v jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  with r as materialized (select * from public.carrier_coverage_rows(v_days, null)),
  per_agent as (
    select r.agent_id, max(r.agent_name) as name,
      count(*) as posted,
      count(*) filter (where r.state = 'on_file') as on_file,
      count(*) filter (where r.state = 'other_code') as other_code,
      count(*) filter (where r.state = 'missing') as missing,
      coalesce(sum(r.annual_premium) filter (where r.state = 'missing'), 0) as missing_ap,
      count(*) filter (where r.state = 'no_feed') as no_feed,
      max(r.posted_on) as last_posted_on,
      string_agg(distinct r.written_under, ', ') filter (where r.state = 'other_code') as other_code_names,
      mode() within group (order by r.reason) filter (where r.state = 'missing') as top_reason
    from r group by r.agent_id
  ), flagged as (
    select pa.*,
      not exists (select 1 from public.carrier_book_policies p join public.agents w on w.id = p.agent_id
                   where coalesce(w.canonical_agent_id, w.id) = pa.agent_id
                     and p.status_bucket not in ('quote', 'started'))
      and not exists (select 1 from public.carrier_book_policies p
                        join public.deals d on d.id = p.site_deal_id
                        join public.agents da on da.id = d.agent_id
                       where coalesce(da.canonical_agent_id, da.id) = pa.agent_id
                         and p.status_bucket not in ('quote', 'started')) as tab_empty
    from per_agent pa
  ), dup as materialized (select * from public.carrier_coverage_counted_twice())
  select jsonb_build_object(
    'as_of', now(), 'window_days', v_days,
    'sources', (select coalesce(jsonb_agg(jsonb_build_object(
                  'carrier', case when f.carrier = 'Chubb' then 'Combined' else f.carrier end,
                  'last_ok_at', f.last_ok_at, 'hours_stale', round(f.hours_stale::numeric, 1)) order by f.carrier), '[]'::jsonb)
                  from public.v_carrier_book_freshness f),
    'merged', (select jsonb_build_object(
                 'linked', (select count(*) from public.carrier_book_policies p where p.site_match = 'client_data'),
                 'numbers', (select count(*) from public.deal_policy_number_merges m where m.outcome in ('filled', 'corrected')),
                 'blocked', (select count(*) from public.deal_policy_number_merges m where m.outcome = 'blocked'))),
    'totals', (select jsonb_build_object(
                  'posted', count(*), 'on_file', count(*) filter (where state = 'on_file'),
                  'other_code', count(*) filter (where state = 'other_code'),
                  'missing', count(*) filter (where state = 'missing'),
                  'missing_ap', coalesce(sum(annual_premium) filter (where state = 'missing'), 0),
                  'no_feed', count(*) filter (where state = 'no_feed'),
                  'agents_missing', (select count(*) from flagged where missing > 0),
                  'agents_empty_tab', (select count(*) from flagged where tab_empty and posted > no_feed)) from r),
    'agents', (select coalesce(jsonb_agg(jsonb_build_object(
                  'agent_id', f.agent_id, 'name', f.name, 'posted', f.posted, 'on_file', f.on_file,
                  'other_code', f.other_code, 'other_code_names', f.other_code_names,
                  'missing', f.missing, 'missing_ap', f.missing_ap, 'no_feed', f.no_feed,
                  'top_reason', f.top_reason, 'last_posted_on', f.last_posted_on, 'tab_empty', f.tab_empty)
                  order by f.missing_ap desc, f.other_code desc, f.name), '[]'::jsonb)
                 from flagged f where f.missing > 0 or f.other_code > 0),
    'deals', (select coalesce(jsonb_agg(to_jsonb(x) order by x.posted_on desc, x.annual_premium desc nulls last), '[]'::jsonb)
                from (select r.deal_id, r.agent_id, r.agent_name as agent, r.client, r.carrier, r.policy_number,
                             r.posted_on, r.annual_premium, r.reason, r.written_under, r.other_poster, r.carrier_number
                        from r where r.state = 'missing'
                       order by r.posted_on desc, r.annual_premium desc nulls last limit 300) x),
    'counted_twice', jsonb_build_object(
        'count', (select count(*) from dup), 'annual_premium', (select coalesce(sum(extra_ap), 0) from dup),
        'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                    'agent', d.site_agent, 'policy_number', d.policy_number, 'source', d.origin,
                    'extra_ap', d.extra_ap, 'site_ap', d.site_ap, 'posted_on', d.posted_on)
                    order by d.posted_on desc), '[]'::jsonb) from dup d)),
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('day', t.snapshot_on, 'missing', t.missing,
                 'missing_ap', t.missing_ap, 'other_code', t.other_code, 'counted_twice', t.counted_twice)
                 order by t.snapshot_on), '[]'::jsonb)
                from (select * from public.carrier_coverage_daily order by snapshot_on desc limit 30) t)
  ) into v;
  return v;
end
$function$;

-- 7. The evidence card accepts a client-details link ----------------------------------------------
CREATE OR REPLACE FUNCTION public.production_policy_cohort(p_start date, p_end date, p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_admin boolean := public.apex_is_admin();
  v_personal uuid[] := '{}'; v_downline uuid[] := '{}'; v_target uuid; v_result jsonb;
begin
  if auth.uid() is null or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid()) then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end <= p_start or p_end > v_today + 1 or p_end-p_start > 3660 then
    raise exception 'Invalid Phoenix date window' using errcode = '22023';
  end if;
  if p_agent_id is not null then
    select coalesce(canonical_agent_id,id) into v_target from public.agents where id=p_agent_id;
    if v_target is null or not (exists(select 1 from public.agents a
      where coalesce(a.canonical_agent_id,a.id)=v_target and a.user_id=auth.uid())
      or public.production_can_read_agent(v_target)) then
      raise exception 'Producer not found or access denied' using errcode = '42501';
    end if;
    v_personal := array[v_target];
  else
    select coalesce(array_agg(distinct coalesce(canonical_agent_id,id)),'{}'::uuid[]) into v_personal
      from public.agents where user_id=auth.uid();
    select coalesce(array_agg(distinct h.member) filter (where not h.member=any(v_personal)),'{}'::uuid[]) into v_downline
      from public.fn_hierarchy_first_hops(v_personal) h;
  end if;

  with native_rows as materialized (
    select d.id,coalesce(a.canonical_agent_id,a.id) as agent_id,d.annual_premium,
      (d.posted_at at time zone 'America/Phoenix')::date as posted_date,
      d.posted_at, d.carrier_id, c.name as carrier
    from public.deals d
    join public.agents a on a.id=d.agent_id
    left join public.carriers c on c.id=d.carrier_id
    where d.source::text='apex_native' and d.posted_at is not null and d.posted_at <= now()
      and lower(coalesce(d.status,'')) not in ('draft','duplicate')
      and (d.posted_at at time zone 'America/Phoenix')::date <= v_today
      and (coalesce(a.canonical_agent_id,a.id)=any(v_personal || v_downline)
        or (p_agent_id is null and v_admin))
  ), cohort as materialized (
    select * from native_rows where posted_date >= p_start and posted_date < p_end
  ), matched as materialized (
    select d.*,m.matches,
      case when m.matches=1 then m.status_bucket end as source_bucket,
      case when m.matches=1 then m.pre_status end as pre_status,
      case when m.matches=1 then m.raw_status end as raw_status,
      case when m.matches=1 then m.carrier_premium end as carrier_premium,
      case when m.matches=1 then m.last_seen_on end as last_seen_on,
      case when m.matches=1 then m.carrier end as matched_carrier
      from cohort d
      left join lateral (
        select count(*) as matches,min(p.status_bucket) as status_bucket,min(p.status_raw) as raw_status,min(p.status_pre) as pre_status,
          min(p.annual_premium) as carrier_premium,min(p.last_seen_on) as last_seen_on,min(p.carrier) as carrier
          from public.carrier_book_policies p
          left join public.agents pa on pa.id=p.agent_id
         where p.site_deal_id=d.id
           and (coalesce(pa.canonical_agent_id,pa.id)=d.agent_id or p.site_match in ('policy_number','client_data'))
           and (lower(p.carrier)=lower(d.carrier)
             or (p.carrier='Chubb' and lower(d.carrier) ~ '(combined|chubb)')
             or (p.carrier='Ethos' and lower(d.carrier) like '%ethos%'))
      ) m on true
  ), evidence as (
    select m.*,
      coalesce(nullif(public.fn_carrier_status_bucket(matched_carrier,raw_status,pre_status,null),'unknown'),source_bucket) as bucket,
      case when source_bucket in ('lapsed','declined','not_taken','abandoned')
        and ((public.fn_carrier_status_bucket(matched_carrier,raw_status,pre_status,null) not in ('unknown',source_bucket))
          or upper(coalesce(raw_status,'')) in ('PAID','ISSUED AND PAID','ISSUED_AND_PAID')) then true
        else false end as conflict,
      case when source_bucket='active' and ((matched_carrier='Ethos' and upper(btrim(raw_status))='PREMIUM_PAYING')
        or upper(btrim(raw_status)) in ('PAID','ISSUED AND PAID','ISSUED_AND_PAID')) then true else false end as paying
      from matched m
  ), supported as (
    select e.*,
      matches=1 and not conflict and bucket in ('pending','active','claim','at_risk','lapsed','declined','not_taken','abandoned') as status_known,
      matches=1 and not conflict and (paying
        or (bucket='pending' and upper(btrim(raw_status)) in ('PENDING_INITIAL_PREMIUM','ISSUED_NOT_PAID','ISSUED, NOT PAID'))
        or bucket in ('declined','not_taken','abandoned')) as payment_supported
      from evidence e
  ), scoped as (
    select 'personal'::text as scope,s.* from supported s where agent_id=any(v_personal)
    union all select 'downline',s.* from supported s where p_agent_id is null and agent_id=any(v_downline)
    union all select 'agency',s.* from supported s where p_agent_id is null and v_admin
  ), totals as (
    select scope,count(*) as posted_policies,
      case when count(*) filter (where annual_premium is null)=0 then coalesce(sum(annual_premium),0) end as posted_ap,
      count(*) filter (where matches=1) as matched_policies,
      count(*) filter (where matches=0) as unmatched_policies,
      count(*) filter (where matches>1) as ambiguous_policies,
      count(*) filter (where status_known) as status_known_policies,
      count(*) filter (where payment_supported) as payment_supported_policies,
      count(*) filter (where paying and not conflict) as paying_status_policies,
      case when count(*) filter (where matches=1)>0
        and count(*) filter (where paying and not conflict and carrier_premium is null)=0
        then coalesce(sum(carrier_premium) filter (where paying and not conflict),0) end as paying_status_ap,
      count(*) filter (where status_known and bucket in ('active','claim')) as in_force_policies,
      count(*) filter (where status_known and bucket='pending') as pending_policies,
      count(*) filter (where status_known and bucket in ('declined','not_taken','abandoned')) as not_placed_policies,
      count(*) filter (where status_known and bucket='at_risk') as at_risk_policies,
      count(*) filter (where status_known and bucket='lapsed') as lapsed_policies,
      count(*) filter (where conflict) as conflicting_policies,
      min(last_seen_on) as oldest_observed_on,max(last_seen_on) as newest_observed_on
      from scoped group by scope
  ), complete as (
    select seed.scope,coalesce(t.posted_policies,0) as posted_policies,
      case when t.scope is null then 0 else t.posted_ap end as posted_ap,
      coalesce(t.matched_policies,0) as matched_policies,coalesce(t.unmatched_policies,0) as unmatched_policies,
      coalesce(t.ambiguous_policies,0) as ambiguous_policies,coalesce(t.status_known_policies,0) as status_known_policies,
      coalesce(t.payment_supported_policies,0) as payment_supported_policies,coalesce(t.paying_status_policies,0) as paying_status_policies,
      t.paying_status_ap,coalesce(t.in_force_policies,0) as in_force_policies,coalesce(t.pending_policies,0) as pending_policies,
      coalesce(t.not_placed_policies,0) as not_placed_policies,coalesce(t.at_risk_policies,0) as at_risk_policies,
      coalesce(t.lapsed_policies,0) as lapsed_policies,coalesce(t.conflicting_policies,0) as conflicting_policies,
      t.oldest_observed_on,t.newest_observed_on
      from (values ('personal'),('downline'),('agency')) seed(scope)
      left join totals t using(scope)
      where seed.scope='personal' or (p_agent_id is null and (seed.scope='downline' or v_admin))
  )
  select jsonb_build_object('viewer_user_id',auth.uid(),'requested_agent_id',p_agent_id,'agent_id',v_target,
    'window',jsonb_build_object('start',p_start,'end_exclusive',p_end),'as_of',now(),'timezone','America/Phoenix',
    'scopes',(select jsonb_object_agg(scope,to_jsonb(c)-'scope') from complete c),
    'basis','Distinct native site deal IDs by posted Phoenix date, excluding persisted draft/duplicate statuses and future timestamps. Current carrier status requires one persisted site_deal_id and carrier link: either the same canonical writer, or an exact policy-number link when the policy was written under another agent''s code. Policy numbers never merge applications. Paying-status rate is unavailable unless every application has supported payment evidence. Status observations are not dated premium receipts.') into v_result;
  return v_result;
end $function$;

-- Apply to the book that is already loaded.
select public.carrier_book_reconcile(true);
select public.carrier_coverage_snapshot();
