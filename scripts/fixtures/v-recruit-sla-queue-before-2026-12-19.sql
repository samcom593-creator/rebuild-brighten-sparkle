-- v_recruit_sla_queue as it ran in production on 2026-12-18 (migration 20261111100200 section 15;
-- pg_get_viewdef matched it). Used by scripts/test-recruit-queue-existing-agents.mjs as the before copy.
create or replace view public.v_recruit_sla_queue with (security_invoker = true) as
with cfg as (
  select public.fn_wp3_cutoff() as cutoff, public.fn_recruit_sam_user_id() as sam
), base as (
  select a.id as application_id,
         a.first_name, a.state, a.license_status::text as license_status, a.created_at,
         a.human_first_contact_at, a.human_last_contact_at,
         coalesce(a.recruiting_owner_user_id, cfg.sam) as owner_user_id,
         (a.recruiting_owner_user_id is null) as owner_defaulted,
         a.next_action, a.next_action_due_at, a.next_review_at,
         a.last_contact_outcome, a.last_contact_outcome_at, a.owner_alerted_at,
         (a.created_at >= cfg.cutoff) as post_deploy,
         nullif(to_jsonb(a) ->> 'email_bounced_at', '')::timestamptz as email_bounced_at,
         greatest(a.last_automated_email_at,
                  (select max(m.sent_at) from public.next_step_messages m where m.application_id = a.id)) as last_automated_touch_at,
         public.fn_phx_business_minutes(a.created_at, now()) as age_business_minutes,
         exists (select 1 from public.interview_events e
                  where e.application_id = a.id and e.canceled_at is null and e.outcome is null
                    and not e.is_backfill_duplicate and e.scheduled_at >= now() - interval '2 hours') as has_open_booking,
         (select max(e.scheduled_at) from public.interview_events e
           where e.application_id = a.id and e.canceled_at is null and e.outcome is null
             and not e.is_backfill_duplicate
             and e.call_track in ('licensed', 'leader', 'onboarding', 'licensing')
             and coalesce(e.ended_at, e.scheduled_at + interval '30 minutes') < now() - interval '2 hours') as call_no_outcome_at,
         exists (select 1 from public.interview_events e
                  where e.application_id = a.id and e.canceled_at is null and not e.is_backfill_duplicate) as ever_booked
    from public.applications a cross join cfg
   where coalesce(a.is_duplicate, false) = false
     and coalesce(a.record_type, 'application') = 'application'
     and a.do_not_contact_at is null
     and a.terminated_at is null
     and a.closed_at is null
     and (a.created_at >= now() - interval '45 days' or a.next_review_at <= now())
     and not public.fn_application_has_agent(a.id)
), staged as (
  select b.*,
         case
           when b.call_no_outcome_at is not null then 'CALL_NO_OUTCOME'
           when b.human_last_contact_at is null and not b.has_open_booking and b.age_business_minutes >= 15 then 'NEW_UNTOUCHED'
           when b.last_contact_outcome = 'callback' and coalesce(b.next_action_due_at, b.last_contact_outcome_at) <= now() then 'CALLBACK'
           when coalesce(b.next_action, '') <> 'MANAGER_CALL_72H_ESCALATION'
                and (b.next_action_due_at <= now() or b.next_review_at <= now()) then 'FOLLOWUP_DUE'
           when b.license_status = 'licensed' and not b.ever_booked then 'LICENSED_UNBOOKED'
         end as sla_state
    from base b
)
select s.application_id, s.first_name, s.state, s.license_status, s.created_at, s.age_business_minutes,
       s.sla_state, s.owner_user_id, public.fn_staff_first_name(s.owner_user_id) as owner_first_name,
       s.owner_defaulted, s.human_first_contact_at, s.human_last_contact_at, s.last_automated_touch_at,
       s.call_no_outcome_at, s.next_action, s.next_action_due_at, s.next_review_at, s.owner_alerted_at,
       s.post_deploy, s.email_bounced_at,
       case s.license_status when 'licensed' then 0 when 'pending' then 1 else 2 end as sort_rank
  from staged s
 where s.sla_state is not null
   and (public.api_is_staff() or public.calendar_is_scheduling_staff()
        or current_user in ('postgres', 'service_role', 'supabase_admin'))
 order by sort_rank, s.created_at;
revoke all on public.v_recruit_sla_queue from public, anon;
grant select on public.v_recruit_sla_queue to authenticated, service_role;
comment on view public.v_recruit_sla_queue is
  'WP3: one row per open recruit needing a human: NEW_UNTOUCHED (no logged human touch 15 business min after apply, no open booking), CALL_NO_OUTCOME (call ended >2h, no outcome), CALLBACK, FOLLOWUP_DUE, LICENSED_UNBOOKED. Staff only. Licensed first, then oldest.';
