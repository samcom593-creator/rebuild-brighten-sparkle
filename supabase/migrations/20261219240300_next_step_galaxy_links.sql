-- Lane onboarding-comms (finding onboarding-11), 2026-12-19.
-- Next Step copy still carried the retired host and two leftovers the dispatcher only hides:
--   * 12 link shapes on https://apex-financial.org (status page, get-licensed, dashboard, training,
--     apply, getting-started, start-contracting, seminar) across next_action_url, SMS, Telegram,
--     candidate and email templates and step copy. The host 308-redirects to galaxyfinancial.org
--     with the same path, so every rewritten link opens the same page; only the brand changes.
--   * 9 template footers with the dead "reply STOP" mailto (hello@apex-financial.org has no
--     mailbox). next-step-dispatch/footer.ts already strips it at send time; this removes it at
--     the source with the same pattern so previews and any other reader agree.
--   * Directive 6 (Sam 2026-12-18): before the state exam an applicant gets written help only.
--     The 'applied' stage candidate text and the applied hour72 / rearm step copy still offered a
--     10-minute call (booking/licensing-questions, calendly licensing-questions). They now point
--     to the status page's written-help form (/status/<id>#ask), the path PR 482 used.
-- Discord stays (Sam 2026-11-26), so first_deal keeps its Discord line. Licensed applicants keep
-- their licensed-call links (directive 6 allows calls once licensed).
-- Idempotent: every UPDATE is guarded on the text it rewrites. Updates text only: nothing is
-- sent, enqueued or deleted.

-- 1. The dead "reply STOP" mailto, same pattern as supabase/functions/next-step-dispatch/footer.ts.
update public.next_step_stages
   set email_body_template = regexp_replace(email_body_template,
         '\s*or\s+<a\s[^>]*href\s*=\s*"mailto:[^"]*@(apex-financial|galaxyfinancial)\.org[^"]*"[^>]*>\s*reply\s+STOP\s*</a>', '', 'gi'),
       updated_at = now()
 where email_body_template ~* 'mailto:[^"]*@(apex-financial|galaxyfinancial)\.org[^"]*"[^>]*>\s*reply\s+STOP';

update public.next_step_step_copy
   set email_body = regexp_replace(email_body,
         '\s*or\s+<a\s[^>]*href\s*=\s*"mailto:[^"]*@(apex-financial|galaxyfinancial)\.org[^"]*"[^>]*>\s*reply\s+STOP\s*</a>', '', 'gi'),
       updated_at = now()
 where email_body ~* 'mailto:[^"]*@(apex-financial|galaxyfinancial)\.org[^"]*"[^>]*>\s*reply\s+STOP';

-- 2. Pre-exam call offers become written help (directive 6).
update public.next_step_stages
   set candidate_message_template = regexp_replace(candidate_message_template,
         'Questions first\? 10-min call: https?://[^[:space:]]+/licensing-questions[^[:space:]]*',
         'Questions? Ask on your status page: https://galaxyfinancial.org/status/{{application_id}}#ask', 'gi'),
       sms_template = regexp_replace(sms_template,
         'Questions first\? 10-min call: https?://[^[:space:]]+/licensing-questions[^[:space:]]*',
         'Questions? Ask on your status page: https://galaxyfinancial.org/status/{{application_id}}#ask', 'gi'),
       telegram_template = regexp_replace(telegram_template,
         'Questions first\? 10-min call: https?://[^[:space:]]+/licensing-questions[^[:space:]]*',
         'Questions? Ask on your status page: https://galaxyfinancial.org/status/{{application_id}}#ask', 'gi'),
       updated_at = now()
 where stage_key = 'applied'
   and concat_ws(' ', candidate_message_template, sms_template, telegram_template) ~* 'Questions first\? 10-min call: https?://[^[:space:]]+/licensing-questions';

update public.next_step_step_copy
   set email_body = '<p>{{first_name}}, if something is holding you back from starting the course, I''d rather hear it. Ask on your status page and recruiting answers you in writing.</p>'
         || '<p><a href="https://galaxyfinancial.org/status/{{application_id}}#ask">Ask your question</a></p><p>Sam</p>'
         || substring(email_body from '\n<hr[\s\S]*$'),
       notes = 'U2, message_map 5b. Written help only before the exam (directive 6, 2026-12-19).',
       updated_at = now()
 where stage_key = 'applied' and step_key = 'hour72'
   and email_body ~* 'licensing-questions'
   and email_body ~ '\n<hr';

update public.next_step_step_copy
   set email_subject = '{{first_name}}, we can help in writing',
       email_body = '<p>{{first_name}}, we had a call on the calendar and didn''t connect. Ask your questions on your status page and recruiting answers you in writing.</p>'
         || '<p><a href="https://galaxyfinancial.org/status/{{application_id}}#ask">Ask your question</a></p><p>Sam</p>'
         || substring(email_body from '\n<hr[\s\S]*$'),
       notes = 'After a no_answer / no_show on an unlicensed applicant''s call. Written help only before the exam (directive 6, 2026-12-19).',
       updated_at = now()
 where stage_key = 'applied' and step_key = 'rearm'
   and email_body ~* 'licensing-questions'
   and email_body ~ '\n<hr';

-- 3. The retired host, everywhere it is still written.
update public.next_step_stages
   set next_action_url            = regexp_replace(next_action_url, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       sms_template               = regexp_replace(sms_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       telegram_template          = regexp_replace(telegram_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       candidate_message_template = regexp_replace(candidate_message_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       email_subject_template     = regexp_replace(email_subject_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       email_body_template        = regexp_replace(email_body_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       manager_alert_template     = regexp_replace(manager_alert_template, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       updated_at = now()
 where concat_ws(' ', next_action_url, sms_template, telegram_template, candidate_message_template,
                 email_subject_template, email_body_template, manager_alert_template) ~* 'https?://(www\.)?apex-financial\.org';

update public.next_step_step_copy
   set email_subject = regexp_replace(email_subject, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       email_body    = regexp_replace(email_body, 'https?://(www\.)?apex-financial\.org', 'https://galaxyfinancial.org', 'gi'),
       updated_at = now()
 where concat_ws(' ', email_subject, email_body) ~* 'https?://(www\.)?apex-financial\.org';
