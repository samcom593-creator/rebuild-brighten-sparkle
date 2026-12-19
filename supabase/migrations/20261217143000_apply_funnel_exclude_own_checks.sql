-- The /apply funnel views counted our own browser checks as visitors.
-- Playwright's iPhone 14 preset sends "iPhone OS 16_0" with Safari "Version/26.x", a pair no
-- real iPhone can send (iOS 16.0 ships Safari 16.0). It slipped past the bot filter, so the
-- conversion view read 3.5% and "degraded" on 2026-12-17. New rows are tagged in track.ts;
-- this excludes the ones already stored. Columns, grants and every other rule are unchanged.
-- Two more signatures, found the same day: a Mac web view with no browser name that opens every
-- public page each six hours (168 /apply visits on 37 days, nothing typed, none finished), and
-- Lighthouse's test phone (54 visits on two days, same). Neither can be a visitor.

create or replace view public.v_apply_funnel_by_source as
WITH pv AS (
         SELECT e.session_id,
            e.created_at,
            e.user_agent,
            e.url,
            e.properties ->> 'referrer'::text AS ref,
            e.properties ->> 'search'::text AS qs,
            row_number() OVER (PARTITION BY e.session_id ORDER BY e.created_at) AS rn
           FROM analytics_events e
          WHERE e.event_name = 'navigation.page_view'::text AND e.user_id IS NULL AND e.created_at >= GREATEST('2026-05-04 00:00:00+00'::timestamp with time zone, now() - '182 days'::interval)
        ), sess AS (
         SELECT pv.session_id,
            min(pv.created_at) AS first_seen,
            max(pv.user_agent) AS ua,
            count(*) AS pv_count,
            bool_or(pv.url = '/apply'::text) AS saw_apply,
            bool_or(pv.url ~~ '/apply/success%'::text) AS saw_success,
            max(pv.ref) FILTER (WHERE pv.rn = 1) AS first_ref,
            max(pv.qs) FILTER (WHERE pv.rn = 1) AS first_qs
           FROM pv
          GROUP BY pv.session_id
        ), tagged AS (
         SELECT sess.first_seen,
            sess.saw_success,
            sess.pv_count,
            (COALESCE(sess.ua, ''::text) ~* 'headless|bot|crawl|spider|playwright|puppeteer|curl|python|lighthouse'::text
                OR COALESCE(sess.ua, ''::text) ~ 'iPhone OS 16_0 like.*Version/(1[7-9]|[2-9][0-9])[.]'::text
                OR COALESCE(sess.ua, ''::text) ~ 'Macintosh.*[(]KHTML, like Gecko[)]$'::text
                OR COALESCE(sess.ua, ''::text) ~ 'Android 11; moto g power [(]2022[)]'::text) AS synthetic,
                CASE
                    WHEN COALESCE(sess.first_ref, ''::text) ~* 'instagram|facebook|fb\.'::text OR COALESCE(sess.first_qs, ''::text) ~* 'utm_source=ig|fbclid'::text THEN 'meta_social'::text
                    WHEN COALESCE(sess.first_qs, ''::text) ~* 'mcp_token'::text THEN 'readymode_dialer'::text
                    WHEN COALESCE(sess.first_qs, ''::text) ~* 'ref='::text THEN 'recruiter_ref'::text
                    WHEN COALESCE(sess.first_ref, ''::text) ~* 'google|bing'::text THEN 'search'::text
                    WHEN COALESCE(sess.first_ref, ''::text) = ''::text THEN 'direct'::text
                    ELSE 'other'::text
                END AS source_class
           FROM sess
          WHERE sess.saw_apply
        )
 SELECT source_class,
        CASE
            WHEN first_seen >= (now() - '28 days'::interval) THEN 'recent_28d'::text
            ELSE 'baseline'::text
        END AS window_label,
    count(*)::integer AS sessions,
    count(*) FILTER (WHERE saw_success)::integer AS conversions,
    round(100.0 * count(*) FILTER (WHERE saw_success)::numeric / NULLIF(count(*), 0)::numeric, 1) AS conv_pct,
    count(*) FILTER (WHERE pv_count = 1)::integer AS single_pageview_sessions,
    min(first_seen) AS first_session_at,
    max(first_seen) AS last_session_at
   FROM tagged
  WHERE NOT synthetic
  GROUP BY source_class, (
        CASE
            WHEN first_seen >= (now() - '28 days'::interval) THEN 'recent_28d'::text
            ELSE 'baseline'::text
        END)
  ORDER BY source_class, (
        CASE
            WHEN first_seen >= (now() - '28 days'::interval) THEN 'recent_28d'::text
            ELSE 'baseline'::text
        END);

create or replace view public.v_apply_funnel_conversion as
WITH sess AS (
         SELECT e.session_id,
            min(e.created_at) AS first_seen,
            max(e.user_agent) AS user_agent,
            bool_or(e.url = '/apply'::text) AS saw_apply,
            bool_or(e.url ~~ '/apply/success%'::text) AS saw_success
           FROM analytics_events e
          WHERE e.event_name = 'navigation.page_view'::text AND e.user_id IS NULL AND e.created_at >= GREATEST('2026-05-04 00:00:00+00'::timestamp with time zone, now() - '182 days'::interval)
          GROUP BY e.session_id
        ), tagged AS (
         SELECT sess.first_seen,
            sess.saw_success,
            (COALESCE(sess.user_agent, ''::text) ~* 'headless|bot|crawl|spider|playwright|puppeteer|curl|python|lighthouse'::text
                OR COALESCE(sess.user_agent, ''::text) ~ 'iPhone OS 16_0 like.*Version/(1[7-9]|[2-9][0-9])[.]'::text
                OR COALESCE(sess.user_agent, ''::text) ~ 'Macintosh.*[(]KHTML, like Gecko[)]$'::text
                OR COALESCE(sess.user_agent, ''::text) ~ 'Android 11; moto g power [(]2022[)]'::text) AS synthetic
           FROM sess
          WHERE sess.saw_apply
        ), agg AS (
         SELECT count(*) FILTER (WHERE NOT tagged.synthetic AND tagged.first_seen >= (now() - '28 days'::interval)) AS recent_sessions,
            count(*) FILTER (WHERE NOT tagged.synthetic AND tagged.first_seen >= (now() - '28 days'::interval) AND tagged.saw_success) AS recent_conversions,
            count(*) FILTER (WHERE NOT tagged.synthetic AND tagged.first_seen < (now() - '28 days'::interval)) AS base_sessions,
            count(*) FILTER (WHERE NOT tagged.synthetic AND tagged.first_seen < (now() - '28 days'::interval) AND tagged.saw_success) AS base_conversions,
            count(*) FILTER (WHERE tagged.synthetic AND tagged.first_seen >= (now() - '28 days'::interval)) AS synthetic_sessions_excluded
           FROM tagged
        )
 SELECT recent_sessions,
    recent_conversions,
    base_sessions,
    base_conversions,
    synthetic_sessions_excluded,
        CASE
            WHEN recent_sessions > 0 THEN round(100.0 * recent_conversions::numeric / recent_sessions::numeric, 1)
            ELSE NULL::numeric
        END AS recent_conv_pct,
        CASE
            WHEN base_sessions > 0 THEN round(100.0 * base_conversions::numeric / base_sessions::numeric, 1)
            ELSE NULL::numeric
        END AS base_conv_pct,
        CASE
            WHEN recent_sessions > 0 AND base_sessions > 0 AND base_conversions > 0 THEN round(recent_conversions::numeric / recent_sessions::numeric / (base_conversions::numeric / base_sessions::numeric), 3)
            ELSE NULL::numeric
        END AS ratio_vs_baseline,
        CASE
            WHEN base_sessions > 0 THEN round(recent_sessions::numeric * (base_conversions::numeric / base_sessions::numeric), 1)
            ELSE NULL::numeric
        END AS expected_conversions_at_baseline,
        CASE
            WHEN recent_sessions < 40 OR base_sessions < 100 OR base_conversions = 0 THEN 'insufficient_data'::text
            WHEN (recent_conversions::numeric / recent_sessions::numeric) < (0.75 * (base_conversions::numeric / base_sessions::numeric)) THEN 'degraded'::text
            ELSE 'ok'::text
        END AS verdict
   FROM agg;
