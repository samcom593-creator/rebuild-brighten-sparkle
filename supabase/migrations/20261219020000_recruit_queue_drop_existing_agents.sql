-- Recruit call queue: drop people who are already active agents.
--
-- On 2026-12-19, 9 of the 74 people in v_recruit_sla_queue were already active agents:
-- 6 of 65 NEW_UNTOUCHED (3 licensed, so they sat at the top of the queue and Sam's call sheet)
-- and 3 of 9 CALL_NO_OUTCOME. Their agent row came from a hire link or a direct add BEFORE
-- they filled in /apply, so agents.source_application_id never points at the application and
-- fn_application_has_agent() says "no agent". The applicant mail gate (fn_next_step_send_gate)
-- already matches by email and skips them as has_agent_row; the queue did not.
--
-- Rule: an application leaves the queue when its email (trimmed, any case) is the email of an
-- agent with status 'active' who is not deactivated, read from the agent's profile (by user_id
-- or profile_id) or the sign-in account. Terminated, deactivated and inactive agents stay in the
-- queue: whether to bring them back is a person's call.
--
-- Set-based on purpose: one read of agent emails, then an anti-join (live: 9.5ms -> 16ms).
-- A per-row OR join over the three email sources measured 163ms; do not use one.

create or replace function public.fn_recruit_queue_agent_app_ids()
returns table (application_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with gate as (
    -- Staff, or a server-side caller with no signed-in user (service role, postgres).
    -- anon has no EXECUTE on this function.
    select (auth.uid() is null or public.api_is_staff() or public.calendar_is_scheduling_staff()) as ok
  ), agent_emails as (
    select distinct lower(btrim(v.email)) as email
      from public.agents g
      left join public.profiles p on p.user_id = g.user_id
      left join public.profiles pp on pp.id = g.profile_id
      left join auth.users u on u.id = g.user_id
      cross join lateral (values (p.email), (pp.email), (u.email)) as v(email)
     where g.status = 'active'
       and not coalesce(g.is_deactivated, false)
       and v.email is not null
       and btrim(v.email) <> ''
  )
  select a.id
    from public.applications a
    join agent_emails e on e.email = lower(btrim(a.email))
   where (select ok from gate)
$$;

revoke all on function public.fn_recruit_queue_agent_app_ids() from public, anon;
grant execute on function public.fn_recruit_queue_agent_app_ids() to authenticated, service_role;
comment on function public.fn_recruit_queue_agent_app_ids() is
  'Application ids whose email belongs to an active, non-deactivated agent (profile by user_id or profile_id, or auth.users). Staff or server callers only; others get no rows. Used by v_recruit_sla_queue.';

-- Same view as 20261111100200 section 15; the only change is the last line of base's WHERE.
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
     and not exists (select 1 from public.fn_recruit_queue_agent_app_ids() x where x.application_id = a.id)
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
  'WP3: one row per open recruit needing a human: NEW_UNTOUCHED (no logged human touch 15 business min after apply, no open booking), CALL_NO_OUTCOME (call ended >2h, no outcome), CALLBACK, FOLLOWUP_DUE, LICENSED_UNBOOKED. Staff only. Licensed first, then oldest. Leaves out anyone who is already an agent: linked by source_application_id, or an active, non-deactivated agent with the same email (fn_recruit_queue_agent_app_ids, 2026-12-19).';
