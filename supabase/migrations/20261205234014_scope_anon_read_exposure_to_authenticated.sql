-- Mirrored from production schema_migrations (applied directly on 20261205).
-- WIB 2026-12-05: two permissive USING(true) SELECT policies were granted TO public,
-- exposing business-sensitive data to the anonymous internet:
--   onboarding_questions  -> answer key (correct_answer, explanation) of the agent onboarding quiz (39 rows)
--   next_step_stages      -> internal recruiting playbook (sms/email/manager-alert templates, cadence, ops notes) (80 rows)
-- Both are only read by AUTHENTICATED surfaces (CourseContent requires user.id; RecruitPipeline is ProtectedRoute admin/manager).
-- Scope the read to `authenticated` so logged-in agents/managers are unaffected and anon gets nothing.
ALTER POLICY "Anyone can view questions" ON public.onboarding_questions TO authenticated;
ALTER POLICY "nss_read_all"            ON public.next_step_stages     TO authenticated;
