-- Production reads: build the deal book once, not twice.
--
-- v_production_unified read v_production_canonical for the deals and then again, through
-- v_external_production_gap, to work out what an outside report has that the book does not.
-- Every reader paid for both, even one agent's rows. On Sam's home page that was about half a
-- second inside the "is a deal feed dark" check alone (owner_production_worklist averaged 3.5s,
-- owner_daily_roster 2.7s for signed-in owners, 2026-12-23).
--
-- Fix: one MATERIALIZED book, read by both. The gap calculation is v_external_production_gap's own
-- text with only its source swapped; if that view's rule changes, change it here too
-- (scripts/test-production-book-once.mjs compares the two). Columns are unchanged.
-- Proved on prod in a rolled-back transaction: identical rows for the full read (1913), 30 days,
-- two single agents, the freshness verdicts, and for signed-in agents, managers, the owner and a
-- stranger (0 rows). Each read about 500ms -> 250ms.
--
-- security_barrier is restated on purpose: CREATE OR REPLACE VIEW drops options it is not given.

set local lock_timeout = '5s';
set search_path = public, extensions;

create or replace view public.v_production_unified with (security_barrier = true) as
 SELECT row_key,
    origin,
    agent_id,
    agent_name,
    client_name,
    carrier,
    product,
    policy_number,
    annual_premium,
    posted_date,
    effective_date,
    status,
    synced_at
   FROM ( WITH book AS MATERIALIZED (
         SELECT row_key, origin, agent_id, agent_name, client_name, carrier, product, policy_number, annual_premium, posted_date, effective_date, status, synced_at
           FROM v_production_canonical
        ), external_gap AS (
 WITH reported AS (
         SELECT production_external_daily_snapshots.agency_name,
            production_external_daily_snapshots.business_date,
            max(production_external_daily_snapshots.reported_policies) AS reported_policies,
            max(production_external_daily_snapshots.reported_alp) AS reported_alp,
            max(production_external_daily_snapshots.updated_at) AS synced_at
           FROM production_external_daily_snapshots
          GROUP BY production_external_daily_snapshots.agency_name, production_external_daily_snapshots.business_date
        ), canonical AS (
         SELECT
                CASE
                    WHEN (fn_agent_subagency(c_1.agent_id) = 'vantage'::text) THEN 'Vantage Financial'::text
                    ELSE 'APEX Financial'::text
                END AS agency_name,
            c_1.posted_date AS business_date,
            (count(*))::integer AS canonical_policies,
            COALESCE(sum(c_1.annual_premium), (0)::numeric) AS canonical_alp
           FROM book c_1
          GROUP BY
                CASE
                    WHEN (fn_agent_subagency(c_1.agent_id) = 'vantage'::text) THEN 'Vantage Financial'::text
                    ELSE 'APEX Financial'::text
                END, c_1.posted_date
        )
 SELECT r.agency_name,
    r.business_date,
    r.reported_policies,
    r.reported_alp,
    COALESCE(c.canonical_policies, 0) AS canonical_policies,
    COALESCE(c.canonical_alp, (0)::numeric) AS canonical_alp,
    GREATEST((r.reported_policies - COALESCE(c.canonical_policies, 0)), 0) AS gap_policies,
    GREATEST((r.reported_alp - COALESCE(c.canonical_alp, (0)::numeric)), (0)::numeric) AS gap_alp,
    r.synced_at
   FROM (reported r
     LEFT JOIN canonical c USING (agency_name, business_date))
  WHERE ((r.reported_policies > COALESCE(c.canonical_policies, 0)) AND (r.reported_alp > COALESCE(c.canonical_alp, (0)::numeric)))
        ), api_days AS (
                 SELECT production_external_daily_snapshots.id,
                    production_external_daily_snapshots.agency_name,
                    production_external_daily_snapshots.business_date,
                    production_external_daily_snapshots.reported_policies,
                    production_external_daily_snapshots.reported_alp,
                    production_external_daily_snapshots.source,
                    production_external_daily_snapshots.external_ref,
                    production_external_daily_snapshots.reported_at,
                    production_external_daily_snapshots.metadata,
                    production_external_daily_snapshots.created_at,
                    production_external_daily_snapshots.updated_at
                   FROM production_external_daily_snapshots
                  WHERE ((production_external_daily_snapshots.source = 'agentcloud_production_api'::text) AND (production_external_daily_snapshots.agency_name = 'Vantage Financial'::text) AND ((production_external_daily_snapshots.metadata ->> 'organization_id'::text) = '00000000-0000-0000-0000-000000000001'::text) AND ((production_external_daily_snapshots.metadata ->> 'verified'::text) = 'true'::text))
                ), legacy AS (
                 SELECT c.row_key,
                    c.origin,
                    c.agent_id,
                    c.agent_name,
                    c.client_name,
                    c.carrier,
                    c.product,
                    c.policy_number,
                    c.annual_premium,
                    c.posted_date,
                    c.effective_date,
                    c.status,
                    c.synced_at
                   FROM book c
                  WHERE (NOT (EXISTS ( SELECT 1
                           FROM api_days a
                          WHERE ((a.business_date = c.posted_date) AND (fn_agent_subagency(c.agent_id) = 'vantage'::text)))))
                UNION ALL
                 SELECT ((((('external-gap:'::text || lower(replace(g.agency_name, ' '::text, '-'::text))) || ':'::text) || (g.business_date)::text) || ':'::text) || (series.n)::text),
                    'external_daily_gap'::text AS text,
                        CASE
                            WHEN (g.agency_name = 'Vantage Financial'::text) THEN '00000000-0000-0000-0000-00000000a008'::uuid
                            ELSE NULL::uuid
                        END AS "case",
                    (g.agency_name || ' (unattributed)'::text),
                    NULL::text AS text,
                    NULL::text AS text,
                    NULL::text AS text,
                    NULL::text AS text,
                    (g.gap_alp / (NULLIF(g.gap_policies, 0))::numeric),
                    g.business_date,
                    NULL::date AS date,
                    'reported_external'::text AS text,
                    g.synced_at
                   FROM (external_gap g
                     CROSS JOIN LATERAL generate_series(1, g.gap_policies) series(n))
                  WHERE ((g.gap_policies > 0) AND (g.gap_alp > (0)::numeric) AND (NOT (EXISTS ( SELECT 1
                           FROM api_days a
                          WHERE ((a.business_date = g.business_date) AND (a.agency_name = g.agency_name))))))
                )
         SELECT legacy.row_key,
            legacy.origin,
            legacy.agent_id,
            legacy.agent_name,
            legacy.client_name,
            legacy.carrier,
            legacy.product,
            legacy.policy_number,
            legacy.annual_premium,
            legacy.posted_date,
            legacy.effective_date,
            legacy.status,
            legacy.synced_at
           FROM legacy
        UNION ALL
         SELECT ((((('agentcloud:'::text || (a.business_date)::text) || ':'::text) || (pr.x ->> 'agent_id'::text)) || ':'::text) || (series.n)::text) AS row_key,
                CASE
                    WHEN (m.apex_agent_id IS NOT NULL) THEN 'agentcloud_producer'::text
                    ELSE 'external_daily_gap'::text
                END AS origin,
            COALESCE(m.apex_agent_id, '00000000-0000-0000-0000-00000000a008'::uuid) AS agent_id,
                CASE
                    WHEN (m.apex_agent_id IS NOT NULL) THEN (pr.x ->> 'name'::text)
                    ELSE 'Vantage Financial (API aggregate)'::text
                END AS agent_name,
            NULL::text AS client_name,
            NULL::text AS carrier,
            NULL::text AS product,
            NULL::text AS policy_number,
            (((pr.x ->> 'premium'::text))::numeric / (NULLIF(((pr.x ->> 'policies'::text))::integer, 0))::numeric) AS annual_premium,
            a.business_date AS posted_date,
            NULL::date AS effective_date,
            'reported_external'::text AS status,
            a.updated_at AS synced_at
           FROM (((api_days a
             CROSS JOIN LATERAL jsonb_array_elements(COALESCE((a.metadata -> 'producers'::text), '[]'::jsonb)) pr(x))
             LEFT JOIN vantage_producer_map m ON (((m.agentcloud_agent_id = (pr.x ->> 'agent_id'::text)) AND (m.apex_agent_id IS NOT NULL))))
             CROSS JOIN LATERAL generate_series(1, GREATEST(COALESCE(((pr.x ->> 'policies'::text))::integer, 0), 0)) series(n))
          WHERE (jsonb_array_length(COALESCE((a.metadata -> 'producers'::text), '[]'::jsonb)) > 0)
        UNION ALL
         SELECT ((('agentcloud-total:'::text || (a.business_date)::text) || ':'::text) || (series.n)::text) AS row_key,
            'external_daily_gap'::text AS origin,
            '00000000-0000-0000-0000-00000000a008'::uuid AS agent_id,
            'Vantage Financial (API aggregate)'::text AS agent_name,
            NULL::text AS client_name,
            NULL::text AS carrier,
            NULL::text AS product,
            NULL::text AS policy_number,
            (a.reported_alp / (NULLIF(a.reported_policies, 0))::numeric) AS annual_premium,
            a.business_date AS posted_date,
            NULL::date AS effective_date,
            'reported_external'::text AS status,
            a.updated_at AS synced_at
           FROM (api_days a
             CROSS JOIN LATERAL generate_series(1, a.reported_policies) series(n))
          WHERE (jsonb_array_length(COALESCE((a.metadata -> 'producers'::text), '[]'::jsonb)) = 0)) q
  WHERE ((CURRENT_USER <> ALL (ARRAY['anon'::name, 'authenticated'::name])) OR ( SELECT api_is_full_reader() AS api_is_full_reader) OR (agent_id = ANY (( SELECT api_scope_agent_ids() AS api_scope_agent_ids)::uuid[])));
