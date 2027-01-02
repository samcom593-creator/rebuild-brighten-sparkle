-- Placeholder values. This one-time import already ran in production.
-- Seed today's XCEL report from the email screenshot Sam shared 2026-05-17.
-- Once the automated ingest is wired, this manual seed gets superseded.

BEGIN;

WITH report AS (
  INSERT INTO xcel_pre_licensing_reports (
    report_date, enrolled_last_30d, enrolled_last_7d, active_last_10d,
    active_pipeline, pct_completed, raw_payload
  ) VALUES (
    '2026-05-17', 10, 1, 8, 13, 50,
    jsonb_build_object('source','manual_seed_from_email_screenshot','seeded_by','dashboard-rebuild')
  )
  ON CONFLICT (report_date) DO UPDATE SET
    enrolled_last_30d = EXCLUDED.enrolled_last_30d,
    enrolled_last_7d  = EXCLUDED.enrolled_last_7d,
    active_last_10d   = EXCLUDED.active_last_10d,
    active_pipeline   = EXCLUDED.active_pipeline,
    pct_completed     = EXCLUDED.pct_completed,
    raw_payload       = EXCLUDED.raw_payload,
    received_at       = now()
  RETURNING id
)
INSERT INTO xcel_pre_licensing_students (
  report_id, course_section, first_name, last_name, email, phone,
  date_enrolled, last_log_in, time_spent_minutes, pct_complete,
  date_completed, course_name, hiring_manager_name
)
SELECT r.id, v.course_section, v.first_name, v.last_name, v.email, v.phone,
       v.date_enrolled::date, v.last_log_in::date, v.time_spent_minutes, v.pct_complete,
       v.date_completed, v.course_name, v.hiring_manager_name
FROM (
  VALUES
  -- ─── Code and Ethics ───
  ('code_and_ethics','Removed','Removed','removed-28@example.invalid','','2026-04-10','2026-05-03',57,48,NULL::date,'California Code and Ethics Pre-licensing','samuel james'),
  -- ─── Life Only ───
  ('life_only','Removed','Removed','removed-40@example.invalid','','2026-05-10','2026-05-17',213,100,'2026-05-12','Florida Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-41@example.invalid','','2026-05-04','2026-05-07',138,48,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-42@example.invalid','','2026-05-04','2026-05-04',1,6,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-43@example.invalid','','2026-05-02','2026-05-07',69,100,'2026-05-03','Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-44@example.invalid','','2026-04-30','2026-05-15',90,96,NULL,'Mississippi Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-45@example.invalid','','2026-04-30','2026-05-05',2681,48,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-46@example.invalid','','2026-04-29','2026-04-30',329,6,NULL,'Florida Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-47@example.invalid','','2026-04-29','2026-05-14',10576,25,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-48@example.invalid','','2026-04-29','2026-04-29',0,0,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-39@example.invalid','','2026-04-13','2026-05-07',216,100,'2026-04-15','Texas Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-14@example.invalid','','2026-04-03','2026-05-16',7850,100,'2026-04-27','Nevada Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-25@example.invalid','','2026-03-31','2026-05-04',123,12,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-20@example.invalid','','2026-03-28','2026-05-03',0,3,NULL,'Wisconsin Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-06@example.invalid','','2026-03-24','2026-05-01',8,3,NULL,'Texas Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-12@example.invalid','','2026-03-23','2026-05-11',133,35,NULL,'Mississippi Pre-licensing',NULL),
  ('life_only','Removed','Removed','removed-38@example.invalid','','2026-03-23','2026-05-03',15627,17,NULL,'Mississippi Pre-licensing',NULL),
  -- ─── Life and Health (Disability) ───
  ('life_and_health','Removed','Removed','removed-22@example.invalid','','2026-03-18','2026-04-29',189,100,'2026-03-20','New Jersey Life and Health Pre-licensing','Richard Ackourey the third')
) AS v(course_section, first_name, last_name, email, phone, date_enrolled, last_log_in, time_spent_minutes, pct_complete, date_completed, course_name, hiring_manager_name)
CROSS JOIN report r;

-- Match the seeded students to applications by email
SELECT fn_match_xcel_students();

COMMIT;
