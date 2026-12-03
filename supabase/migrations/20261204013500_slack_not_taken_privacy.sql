-- Carrier history is recorded independently of the optional Slack notification.
create or replace trigger trg_queue_policy_status_slack
  after insert on public.carrier_book_status_events
  for each row when (new.to_bucket <> 'not_taken')
  execute function public.fn_queue_policy_status_slack();

-- Close outstanding attempts and keep the original delivery history.
update public.outbox_events
   set status = 'cancelled_retired', processed_at = now(), locked_at = null,
       last_error_redacted = 'Not-taken policy alerts are disabled for Slack', updated_at = now()
 where destination = 'slack' and event_type = 'policy.status_changed'
   and payload->>'toBucket' = 'not_taken'
   and status not in ('delivered', 'cancelled_retired');

update public.messaging_delivery_receipts r
   set status = 'suppressed', next_attempt_at = null, retry_after_seconds = null,
       last_error_redacted = 'Not-taken policy alerts are disabled for Slack', updated_at = now()
  from public.outbox_events e
 where e.id = r.outbox_event_id and e.destination = 'slack' and e.event_type = 'policy.status_changed'
   and e.payload->>'toBucket' = 'not_taken' and r.status not in ('delivered', 'suppressed');

-- Also reject manual requeues and direct enqueues that bypass the carrier trigger.
alter table public.outbox_events add constraint slack_not_taken_policy_terminal
  check (destination is distinct from 'slack' or event_type <> 'policy.status_changed'
      or (payload->>'toBucket') is distinct from 'not_taken'
      or status in ('delivered', 'cancelled_retired'));
