-- 2026-11-29: apex-doctor flagged 39 "hired+licensed agents" with no course/discord routing rows and no
-- agent.hired notification. All 39 are agents rows with origin = 'import' created in one batch on
-- 2026-11-27 22:43 (no login, no application, never sold): a roster import, not a hire. The onboarding
-- and notification triggers skip imports on purpose, so the two cohort views must too, or every import
-- reads as 39 silent hires and tempts someone to fire 39 "welcome" posts at people Sam did not hire.

create or replace view public.v_hired_licensed_missing_course as
SELECT a.id,
       COALESCE(p.full_name, a.display_name, a.agent_code, 'unknown'::text) AS name,
       p.email, a.status, a.onboarding_stage, a.license_status, a.has_training_course,
       a.stage_changed_at, a.contracted_at, a.created_at,
       (SELECT count(*)::integer
          FROM (VALUES ('course'::text), ('discord'::text)) k(kind)
         WHERE NOT EXISTS (SELECT 1 FROM agent_onboarding_queue q WHERE q.agent_id = a.id AND q.email_kind = k.kind)) AS missing_queue_row_count,
       (COALESCE(a.has_training_course, false) = false
        OR EXISTS (SELECT 1 FROM (VALUES ('course'::text), ('discord'::text)) k(kind)
                    WHERE NOT EXISTS (SELECT 1 FROM agent_onboarding_queue q WHERE q.agent_id = a.id AND q.email_kind = k.kind))) AS is_routing_gap
  FROM agents a
  LEFT JOIN profiles p ON p.user_id = a.user_id
 WHERE COALESCE(a.is_deactivated, false) = false
   AND a.license_status = 'licensed'::license_status
   AND (a.onboarding_stage = 'live'::onboarding_stage OR a.status = 'active'::agent_status)
   AND COALESCE(a.origin, '') <> 'import'
   AND (COALESCE(a.has_training_course, false) = false
        OR EXISTS (SELECT 1 FROM (VALUES ('course'::text), ('discord'::text)) k(kind)
                    WHERE NOT EXISTS (SELECT 1 FROM agent_onboarding_queue q WHERE q.agent_id = a.id AND q.email_kind = k.kind)));

create or replace view public.v_hire_notification_gaps as
SELECT a.id AS agent_id, a.display_name, a.created_at,
       CASE WHEN EXISTS (SELECT 1 FROM vantage_producer_map m WHERE m.apex_agent_id = a.id AND a.created_at >= m.created_at)
            THEN 'attribution_stub'::text ELSE 'unnotified_hire'::text END AS gap_class,
       (SELECT 'vantage_producer_map '::text || m.agentcloud_agent_id || ' created '::text
               || to_char(m.created_at AT TIME ZONE 'UTC'::text, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'::text)
               || ', agents row created after it'::text
          FROM vantage_producer_map m
         WHERE m.apex_agent_id = a.id AND a.created_at >= m.created_at
         LIMIT 1) AS stub_evidence,
       left(COALESCE(a.notes, ''::text), 240) AS operator_notes
  FROM agents a
 WHERE a.status = 'active'::agent_status
   AND COALESCE(a.is_deactivated, false) = false
   AND COALESCE(a.is_inactive, false) = false
   AND COALESCE(a.agent_code, ''::text) NOT LIKE 'GHOST_%'::text
   AND COALESCE(a.origin, '') <> 'import'
   AND a.created_at > '2026-08-27 02:00:00+00'::timestamp with time zone
   AND NOT EXISTS (SELECT 1 FROM outbox_events o WHERE o.idempotency_key = 'agent.hired:'::text || a.id::text || ':slack'::text);
