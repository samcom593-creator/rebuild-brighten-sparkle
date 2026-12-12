-- Mirrored from production schema_migrations (applied directly on 20261206).
CREATE OR REPLACE VIEW v_production_integrity AS
 WITH u AS (
         SELECT v_production_unified.row_key,
            v_production_unified.origin,
            v_production_unified.agent_id,
            v_production_unified.agent_name,
            v_production_unified.client_name,
            v_production_unified.carrier,
            v_production_unified.policy_number,
            v_production_unified.annual_premium,
            v_production_unified.posted_date,
            v_production_unified.synced_at
           FROM v_production_unified
        ), true_dups AS (
         SELECT upper(btrim(u.policy_number)) AS pn,
            lower(btrim(COALESCE(u.client_name, ''::text))) AS cn,
            regexp_replace(lower(COALESCE(u.carrier, ''::text)), '[^a-z0-9]+'::text, ''::text, 'g'::text) AS carr,
            count(*) AS n,
            sum(u.annual_premium) AS alp,
            max(u.posted_date) AS newest_posted,
            count(DISTINCT u.agent_id) AS agents
           FROM u
          WHERE ((NULLIF(btrim(u.policy_number), ''::text) IS NOT NULL) AND (NOT fn_policy_number_report_placeholder(u.policy_number)))
          GROUP BY (upper(btrim(u.policy_number))), (lower(btrim(COALESCE(u.client_name, ''::text)))), (regexp_replace(lower(COALESCE(u.carrier, ''::text)), '[^a-z0-9]+'::text, ''::text, 'g'::text))
         HAVING (count(*) > 1)
        ), carrier_mismatch AS (
         SELECT upper(btrim(u.policy_number)) AS pn,
            lower(btrim(COALESCE(u.client_name, ''::text))) AS cn,
            count(DISTINCT regexp_replace(lower(COALESCE(u.carrier, ''::text)), '[^a-z0-9]+'::text, ''::text, 'g'::text)) AS carriers,
            max(u.posted_date) AS newest_posted
           FROM u
          WHERE ((NULLIF(btrim(u.policy_number), ''::text) IS NOT NULL) AND (NOT fn_policy_number_report_placeholder(u.policy_number)))
          GROUP BY (upper(btrim(u.policy_number))), (lower(btrim(COALESCE(u.client_name, ''::text))))
         HAVING (count(DISTINCT regexp_replace(lower(COALESCE(u.carrier, ''::text)), '[^a-z0-9]+'::text, ''::text, 'g'::text)) > 1)
        ), placeholder AS (
         SELECT u.row_key,
            u.origin,
            u.agent_id,
            u.agent_name,
            u.client_name,
            u.policy_number,
            u.annual_premium,
            u.posted_date,
            u.synced_at
           FROM u
          WHERE fn_policy_number_report_placeholder(u.policy_number)
        )
 SELECT ( SELECT count(*) AS count
           FROM true_dups) AS dup_groups_all_time,
    ( SELECT COALESCE(sum(true_dups.n), (0)::numeric) AS "coalesce"
           FROM true_dups) AS dup_rows_all_time,
    ( SELECT COALESCE(round(sum(true_dups.alp), 2), (0)::numeric) AS "coalesce"
           FROM true_dups) AS dup_alp_all_time,
    ( SELECT count(*) AS count
           FROM true_dups
          WHERE (true_dups.agents > 1)) AS dup_groups_cross_agent,
    ( SELECT count(*) AS count
           FROM true_dups
          WHERE (true_dups.newest_posted > (fn_production_integrity_anchor())::date)) AS dup_groups_since_anchor,
    ( SELECT count(*) AS count
           FROM placeholder) AS placeholder_rows_all_time,
    ( SELECT COALESCE(round(sum(placeholder.annual_premium), 2), (0)::numeric) AS "coalesce"
           FROM placeholder) AS placeholder_alp_all_time,
    ( SELECT count(*) AS count
           FROM placeholder
          WHERE (placeholder.posted_date >= date_trunc('month'::text, (((now() AT TIME ZONE 'America/Phoenix'::text))::date)::timestamp with time zone))) AS placeholder_rows_mtd,
    ( SELECT count(*) AS count
           FROM placeholder
          WHERE (placeholder.posted_date > (fn_production_integrity_anchor())::date)) AS placeholder_rows_since_anchor,
    ( SELECT count(*) AS count
           FROM deals d
          WHERE (((d.source)::text = 'apex'::text) AND (d.status IS DISTINCT FROM 'draft'::text))) AS native_source_apex_outside_unified,
    ( SELECT count(*) AS count
           FROM u
          WHERE ((u.origin = 'external_daily_gap'::text) AND (u.posted_date < (((now() AT TIME ZONE 'America/Phoenix'::text))::date - 14)))) AS gap_rows_older_than_14d,
    fn_production_integrity_anchor() AS anchor,
    now() AS measured_at,
    ( SELECT count(*) AS count
           FROM placeholder p
          WHERE ((p.posted_date > (fn_production_integrity_anchor())::date) AND (p.origin <> 'external_daily_gap'::text))) AS placeholder_rows_chaseable_since_anchor,
    ( SELECT count(*) AS count
           FROM placeholder p
          WHERE ((p.posted_date > (fn_production_integrity_anchor())::date) AND (p.origin = 'external_daily_gap'::text))) AS placeholder_rows_structural_since_anchor,
    ( SELECT count(*) AS count
           FROM placeholder p
          WHERE ((p.posted_date >= date_trunc('month'::text, (((now() AT TIME ZONE 'America/Phoenix'::text))::date)::timestamp with time zone)) AND (p.origin <> 'external_daily_gap'::text))) AS placeholder_rows_chaseable_mtd,
    ( SELECT COALESCE(string_agg(DISTINCT p.origin, ', '::text ORDER BY p.origin), 'none'::text) AS "coalesce"
           FROM placeholder p
          WHERE ((p.posted_date > (fn_production_integrity_anchor())::date) AND (p.origin <> 'external_daily_gap'::text))) AS placeholder_chaseable_origins,
    ( SELECT count(*) AS count
           FROM carrier_mismatch) AS carrier_mismatch_groups_all_time,
    ( SELECT count(*) AS count
           FROM carrier_mismatch
          WHERE (carrier_mismatch.newest_posted > (fn_production_integrity_anchor())::date)) AS carrier_mismatch_groups_since_anchor;
