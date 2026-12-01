-- The milestone reports read only the dates of calls for each attributed
-- agent. One covered range replaces the bitmap intersection and heap read.
-- The onboarding report uses email and sms rows, so keep other activity out
-- of its date scan. These indexes leave evidence and role checks unchanged.
set local lock_timeout = '1s';
set local statement_timeout = '8s';

create index if not exists readymode_calls_agent_started_at
  on public.readymode_dialer_calls (agent_id, call_started_at);

create index if not exists notification_log_email_sms_created
  on public.notification_log (created_at desc)
  where channel in ('sms', 'email');
