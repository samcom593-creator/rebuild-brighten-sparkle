-- Producer reads: compute the AgentLink-book and external-deal lookups once, not once per policy.
--
-- v_unlogged_carrier_book drops a carrier-book policy when the retired AgentLink book or a manual
-- external deal already holds it. Both checks were NOT EXISTS subqueries against
-- v_agentlink_book_scoped / production_external_deals. When a read narrows the production view
-- to one agent (producer_month_workspace, momentum, deal status, scoreboard), the planner runs
-- them as nested loops: the AgentLink dedupe and its fn_book_agent_name_known() filter ran 134
-- times per read. Live on 2026-12-20: one agent's 180-day production read took 1.6-1.7s, 1.5s
-- of it in that loop; producer_month_workspace averaged 2.2s for signed-in agents.
--
-- Fix: the two lookups are MATERIALIZED CTEs (agentlink_keys, external_keys) built once per read,
-- with the same filters; the NOT EXISTS probes only compare carrier and policy keys. Nothing else
-- changes and the columns are the same. Proved on prod in a rolled-back transaction: identical
-- rows (622/622 carrier book, 1833/1833 production, 4 top agents' 180-day reads), one-agent read
-- 1.6s -> 0.27s, whole view 220ms -> 241ms (noise).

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
            0 AS priority,
            p_1.status_pre,
            p_1.insured_age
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
            1,
            NULL::text AS status_pre,
            NULL::smallint AS insured_age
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
            f.status_pre,
            f.insured_age,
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
            f.carrier_key,
            f.status_pre,
            f.insured_age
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
        ), ethos_clients AS MATERIALIZED (
         SELECT c.policy_key,
            fn_book_client_key(c.client_name) AS client_key,
            COALESCE(c.sold_on, c.effective_on) AS app_date,
            c.insured_age,
            c.status_pre,
            COALESCE(fn_carrier_bucket_written(c.status_bucket), false) AS written
           FROM carrier_book_policies c
          WHERE c.carrier = 'Ethos'::text AND fn_book_client_key(c.client_name) IS NOT NULL
        ), ethos_native_clients AS MATERIALIZED (
         SELECT d.id AS site_deal_id,
            fn_book_client_key(concat_ws(' '::text, d.client_first_name, d.client_last_name)) AS client_key,
            COALESCE(d.application_date, d.created_at::date) AS app_date,
                CASE
                    WHEN d.client_dob > '1901-01-01'::date THEN d.client_dob
                    ELSE NULL::date
                END AS client_dob
           FROM deals d
             JOIN carriers c ON c.id = d.carrier_id
          WHERE lower(btrim(c.name)) = 'ethos'::text AND d.source::text = 'apex_native'::text AND d.annual_premium IS NOT NULL AND (lower(COALESCE(d.status, ''::text)) <> ALL (ARRAY['draft'::text, 'lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT (EXISTS ( SELECT 1
                   FROM v_carrier_dead_site_deals dead
                  WHERE dead.deal_id = d.id)) AND fn_book_client_key(concat_ws(' '::text, d.client_first_name, d.client_last_name)) IS NOT NULL
        ), agentlink_keys AS MATERIALIZED (
         SELECT
                CASE lower(btrim(b.carrier))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(b.carrier))
                END AS carrier_key,
            fn_carrier_pn_key(b.policy_number) AS policy_key,
            b.is_dead
           FROM v_agentlink_book_scoped b
          WHERE b.agent_id IS NOT NULL OR fn_book_agent_name_known(b.agent_name)
        ), external_keys AS MATERIALIZED (
         SELECT
                CASE lower(btrim(e.carrier))
                    WHEN 'chubb'::text THEN 'combined'::text
                    ELSE lower(btrim(e.carrier))
                END AS carrier_key,
            fn_carrier_pn_key(e.policy_number) AS policy_key
           FROM production_external_deals e
          WHERE (e.source <> ALL (ARRAY['carrier_ethos'::text, 'carrier_chubb'::text])) AND (lower(COALESCE(e.status, ''::text)) <> ALL (ARRAY['duplicate'::text, 'lapsed'::text, 'cancelled'::text, 'charged_back'::text, 'withdrawn'::text, 'not_taken'::text, 'declined'::text])) AND NOT fn_agent_is_roster_excluded(e.agent_id)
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
           FROM agentlink_keys k
          WHERE k.carrier_key = p.carrier_key AND k.policy_key = p.policy_key AND (k.is_dead IS NOT TRUE OR NOT COALESCE(fn_carrier_bucket_written(p.status_bucket), false)))) AND NOT (EXISTS ( SELECT 1
           FROM external_keys k
          WHERE k.carrier_key = p.carrier_key AND k.policy_key = p.policy_key)) AND NOT (p.carrier_key = 'ethos'::text AND p.status_pre = 'APPROVED_INSTANT'::text AND fn_book_client_key(p.client_name) IS NOT NULL AND ((EXISTS ( SELECT 1
           FROM ethos_clients s
          WHERE s.client_key = fn_book_client_key(p.client_name) AND s.policy_key <> p.policy_key AND abs(s.app_date - p.posted_date) <= 7 AND (s.insured_age IS NULL OR p.insured_age IS NULL OR abs(s.insured_age - p.insured_age) <= 2) AND (s.status_pre IS DISTINCT FROM 'APPROVED_INSTANT'::text AND s.written OR s.status_pre = 'APPROVED_INSTANT'::text AND ROW(s.app_date, s.policy_key) > ROW(p.posted_date, p.policy_key)))) OR (EXISTS ( SELECT 1
           FROM ethos_native_clients n
          WHERE n.client_key = fn_book_client_key(p.client_name) AND abs(n.app_date - p.posted_date) <= 7 AND (n.client_dob IS NULL OR p.insured_age IS NULL OR abs(date_part('year'::text, age(p.posted_date::timestamp, n.client_dob::timestamp)) - p.insured_age::double precision) <= 2::double precision) AND n.site_deal_id IS DISTINCT FROM p.site_deal_id))));
