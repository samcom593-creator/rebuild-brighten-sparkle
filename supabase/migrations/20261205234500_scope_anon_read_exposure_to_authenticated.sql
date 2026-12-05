-- WIB 2026-12-05: close anonymous read-exposure on two business-sensitive tables.
-- Both had a permissive USING(true) SELECT policy granted TO public, so the anon key
-- shipped in the SPA bundle returned their full contents to the open internet:
--   onboarding_questions -> answer key (correct_answer, explanation) of the agent
--                           onboarding/sales quiz (39 rows)
--   next_step_stages     -> internal recruiting playbook: sms/email/manager-alert
--                           templates, cadence timing, internal ops notes (80 rows)
-- Neither is read by any anonymous surface:
--   * CourseContent.tsx reads onboarding_questions only after useAuth() + `if (!user?.id) return;`
--   * next_step_stages is read only by RecruitPipeline, a ProtectedRoute (admin/manager/va).
-- Scope the read to `authenticated` (policy stays USING(true), so logged-in agents/managers
-- are unaffected); anon is default-denied by RLS and now receives [].
ALTER POLICY "Anyone can view questions" ON public.onboarding_questions TO authenticated;
ALTER POLICY "nss_read_all"            ON public.next_step_stages     TO authenticated;
