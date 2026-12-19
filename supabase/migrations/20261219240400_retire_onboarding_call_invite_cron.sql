-- Lane onboarding-comms (finding onboarding-14), 2026-12-19.
-- Sam ended onboarding calls on 2026-12-09 and /booking/onboarding-call now opens the onboarding
-- video. Two leftovers of the call plumbing are retired here; the parts that still do a job stay.
--
-- RETIRED
--   * cron 'apex-onboarding-call-invites-5min': posts to the onboarding-call-invites function
--     288 times a day to drain public.onboarding_call_invites, which has 0 queued rows and no new
--     row since 2026-12-09 17:33Z (no onboarding booking since; 0 future bookings). The function
--     stays deployed; to restore, re-run the cron.schedule block from
--     20260826052000_onboarding_calls_live.sql.
--   * 39 agent_onboarding_queue rows of the retired 'hired_whatsapp' kind, parked by the
--     2026-11-27 Ethos import (target_send_at NULL, never selected). They get the same terminal
--     state send-agent-onboarding-email writes for that kind (attempt_count 5, retired_channel),
--     so the queue reads honestly. sent_at stays NULL: nothing is claimed as sent. Meta is kept.
--
-- KEPT, ON PURPOSE (the finding proposed removing them; measured, they deliver the video)
--   * fn_enqueue_hired_licensed_onboarding -> fn_enqueue_onboarding_call_booking: the queue kind
--     'onboarding_call' is a legacy name. send-agent-onboarding-email sends it as the onboarding
--     video email (buildOnboardingVideoEmail), so removing the call would stop the video.
--   * cron 'apex-onboarding-call-gap-sweep' (fn_sweep_onboarding_call_gaps): the safety net that
--     queues that same video email for recent licensed hires the on-hire trigger missed.
--
-- Idempotent and guarded. Sends nothing, enqueues nothing, deletes nothing.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'apex-onboarding-call-invites-5min') then
    perform cron.unschedule('apex-onboarding-call-invites-5min');
  end if;
end $$;

update public.agent_onboarding_queue
   set attempt_count = 5,
       last_error = 'retired_channel: use Slack onboarding',
       meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('retired_at', now(), 'retired_by', '20261219240400')
 where email_kind = 'hired_whatsapp'
   and sent_at is null
   and attempt_count < 5;
