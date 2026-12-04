-- Recovery queue follow-up. Producers had no way to see that carrier checks were
-- waiting for them, and after the one-time seed in 20261130120000 nothing opened
-- a case when a deal became overdue.

-- 1. The signed-in person's own due count, for a dashboard banner.
-- The case tables stay closed to the browser. This function answers one question
-- about the caller and returns one number. "Due" is the worklist's "Due now"
-- filter: an open case whose due time has passed and that has no upcoming booking.
-- With no signed-in caller it returns NULL, so "unknown" can never read as 0.
create or replace function public.client_service_due_count() returns integer
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else (
    select count(*)::integer
    from public.client_service_cases c
    where c.owner_user_id = auth.uid()
      and c.status in ('open','waiting_client','waiting_carrier')
      and c.due_at <= now()
      and not exists (
        select 1 from public.client_service_bookings b
        where b.case_id = c.id and b.scheduled_at >= now()
          and b.canceled_at is null and not b.no_show
      )
  ) end
$$;
revoke all on function public.client_service_due_count() from public, anon, authenticated;
grant execute on function public.client_service_due_count() to authenticated, service_role;

-- 2. Open a carrier verification case for each deal that has become overdue.
-- The rule is the one the queue already uses (the seed in 20261130120000 and the
-- owner's "Overdue through me" list): another producer's deal that the owner
-- submitted or manages, not a duplicate, labeled Lapse Pending, or labeled
-- Issued Not Paid, Approved, Pending or In Review and posted at least 7 days ago.
-- The case goes to the writing producer and is due at once, like the seeded ones.
-- A producer who has been deactivated, switched off or terminated is skipped:
-- nobody could work that case, and the deal stays on the owner's list instead.
-- Opening a case is a plain insert. It sends nothing to anyone.
-- Safe to repeat: a deal that already has a case in any status is never selected,
-- and the unique deal_id settles a race with a producer opening the same case by
-- hand. Each run opens at most p_limit cases (1 to 500), Lapse Pending first,
-- then oldest posted first.
create or replace function public.client_service_open_overdue_cases(p_limit integer default 100)
returns integer
language sql set search_path = '' as $$
  with owner as (
    select public.fn_recruit_sam_user_id() as user_id
  ), overdue as (
    select d.id as deal_id, a.user_id as owner_user_id,
      case when d.policy_status_standard = 'Lapse Pending' then 'policy' else 'application' end as intent,
      concat_ws(' ', d.client_first_name, d.client_last_name) as first_name, d.client_phone as phone
    from public.deals d
    join public.agents a on a.id = d.agent_id and a.user_id is not null
    join auth.users u on u.id = a.user_id
    cross join owner o
    where o.user_id is not null and a.user_id <> o.user_id and d.duplicate_of_deal_id is null
      and a.is_deactivated is not true and a.is_inactive is not true
      and a.status::text is distinct from 'terminated'
      and (d.submitted_by_user_id = o.user_id or exists (
        select 1 from public.agents m where m.id = d.manager_id and m.user_id = o.user_id
      ))
      and (d.policy_status_standard = 'Lapse Pending' or (
        d.policy_status_standard in ('Issued, Not Paid','Approved','Pending','In Review')
        and d.posted_at <= now() - interval '7 days'
      ))
      and not exists (select 1 from public.client_service_cases s where s.deal_id = d.id)
    order by (d.policy_status_standard = 'Lapse Pending') desc, d.posted_at, d.id
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ), opened as (
    insert into public.client_service_cases (owner_user_id, intent, source, deal_id, first_name, phone, due_at)
    select owner_user_id, intent, 'deal', deal_id, first_name, phone, now() from overdue
    on conflict (deal_id) do nothing
    returning 1
  )
  select count(*)::integer from opened
$$;
revoke all on function public.client_service_open_overdue_cases(integer) from public, anon, authenticated;
grant execute on function public.client_service_open_overdue_cases(integer) to service_role;

-- Once a day at 03:58 America/Phoenix. pg_cron on this project runs in UTC and
-- Phoenix is UTC-7 all year, so that is 10:58 UTC. No other job names minute 58,
-- and the nightly lead pool rebuild that starts at :17 has finished by then.
-- Scheduling by name replaces this job only. No other job is read or changed.
do $migration$
begin
  if coalesce(current_setting('cron.timezone', true), 'GMT') not in ('GMT', 'UTC', 'Etc/UTC') then
    raise exception 'The recovery case sweep is scheduled for the Phoenix night and requires pg_cron in UTC';
  end if;
  perform cron.schedule('galaxy-open-overdue-recovery-cases', '58 10 * * *',
    $job$set lock_timeout = '2s'; set statement_timeout = '20s'; select public.client_service_open_overdue_cases(100);$job$);
end;
$migration$;
