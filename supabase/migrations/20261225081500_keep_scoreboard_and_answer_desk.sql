-- MP-316 The Keep, night 0 (2026-12-25): the scoreboard and the answer desk.
--
-- SCOREBOARD
-- One shared filter decides who is a hire (galaxy_operations.v_keep_hires): an agents row created on or
-- after 2026-10-01 Phoenix time that is not a merged duplicate, not one of the 39 contract holders imported
-- on 2026-11-27 (metadata source ethos_hierarchy, origin import), not a placeholder seat
-- (public.is_placeholder_agent, the single source since 20261005003000), not a test row (metadata keep_test
-- = 'true', the flag the referee's test hires must carry) and not either owner login.
-- Present = the latest of: a workspace session or sign-in, a dial, a posted deal, a finished training item.
-- Kept at day N = present on or after day N from hire, counted only for hires at least N days old.
-- Measured on production 2026-12-25 01:00 Phoenix, 79 hires: with sessions alone the MP-316 baseline
-- reproduces exactly (ever seen 71, kept 22/71, 13/64, 4/26); with every signal above it reads 76 and
-- 25/71, 15/64, 5/26. Both rulers are kept and never mixed. The session ruler (session_* columns: a
-- workspace session in auth.sessions only) is the one the MP-316 targets and the 2026-12-25 baseline use.
-- The every-signal ruler (ever_seen, present_*, kept_*) is a second ruler whose baseline is its own first
-- snapshot. The daily snapshot, starting with the one this migration takes, is the comparison.
-- The help columns carry the desk's open work: requests open more than 24 hours with nobody assigned
-- (count and the oldest one's age in hours) for each cohort's hires, and on the 'all' row the same for the
-- whole desk plus requests past their internal answer target. The owner screen reads the snapshot.
-- Agency-wide numbers are owner-only: public.keep_scoreboard() refuses anyone but is_sam(),
-- v_keep_scoreboard is a security_invoker view over it, and snapshot rows are readable by is_sam() only.
-- A function-level statement_timeout was probed on production (PostgreSQL 17.6, 300ms limit around a 1.2s
-- sleep) and did not cancel the calling statement, so this read is kept cheap by its shape instead: about
-- 80 hires, each an index lookup in small tables.
--
-- ANSWER DESK, inside support_requests (no second ticket system)
--  1. Acknowledge. Every new request gets one in-app notification to the person who filed it, saying who
--     has it. It names no answer time: a time that depends on a person answering is never promised to a hire
--     (MP-316). answer_by (5 PM Phoenix on the next weekday) is an internal target for the owner's
--     past-target count only and is never shown to the person who filed it. Nothing turns a
--     public.notifications row into an email, text or push: the table has no triggers and its live readers
--     only check for duplicates.
--  2. Clear what a rule can. Every 15 minutes an open 'Get a Dialer' request is resolved when the checks
--     behind the owner's "Already enabled" seat action all pass and dialer_seat_eval() shows the seat on with
--     no block. This function updates the request itself (galaxy_seat_requests is left alone), writes a note
--     the agent reads, stamps resolved_at and resolved_by_rule, and tells the agent in the app. It never
--     switches a seat, changes a seat rule or touches dues.
--  3. Close the loop. Every resolve or close by a person (the Support Desk reply, the owner's one-tap seat
--     Enable) writes the person who filed it one in-app notice with the answer, in the same transaction. A
--     request the rule resolves gets only the rule's own notice.
--  4. No alarm writes to owner_priority_items tonight: an insert there texts the owner through paid credits
--     with wording that only knows deals and recruits. The overdue count lives in the scoreboard instead.
-- Switch: system_settings keep_answer_desk_enabled = 'false' stops 1, 2 and 3 and leaves the desk as before.
begin;
set local lock_timeout = '2s';

-- Columns first: the scoreboard below reads answer_by.
alter table public.support_requests
  add column if not exists answer_by timestamptz,
  add column if not exists resolved_by_rule text;
comment on column public.support_requests.answer_by is
  'Internal answer target: 5 PM Phoenix on the next weekday. Set on insert. Never shown to the person who filed it.';
comment on column public.support_requests.resolved_by_rule is
  'Set when a rule, not a person, resolved the request (dialer_seat_on).';

-- ---------------------------------------------------------------------------------------------------
-- Scoreboard
-- ---------------------------------------------------------------------------------------------------
create or replace view galaxy_operations.v_keep_hires as
select a.id as agent_id,
       a.user_id,
       a.created_at as hired_at,
       to_char(a.created_at at time zone 'America/Phoenix', 'YYYY-MM') as cohort,
       a.license_status::text = 'licensed' as licensed,
       a.slack_joined_at,
       a.first_deal_at
from public.agents a
where a.created_at >= timestamptz '2026-10-01 00:00:00 America/Phoenix'
  and a.canonical_agent_id is null
  and coalesce(a.metadata->>'source', '') <> 'ethos_hierarchy'
  and coalesce(a.origin, '') <> 'import'
  and not public.is_placeholder_agent(a.agent_code, a.user_id)
  and coalesce(a.metadata->>'keep_test', '') <> 'true'
  and (a.user_id is null or a.user_id not in ('71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,
                                               '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid));
revoke all on galaxy_operations.v_keep_hires from public, anon, authenticated;

create or replace function galaxy_operations.keep_scoreboard_compute()
returns table (
  cohort text, hires integer, licensed integer, ever_seen integer, present_7d integer, present_14d integer,
  kept_7d integer, kept_7d_of integer, kept_14d integer, kept_14d_of integer, kept_30d integer, kept_30d_of integer,
  session_ever_seen integer, session_present_14d integer,
  session_kept_7d integer, session_kept_14d integer, session_kept_30d integer,
  in_slack integer, seat_on integer, called_7d integer, first_deal integer,
  open_help_hires integer, open_help_requests integer, help_waiting_24h integer, help_waiting_oldest_hours integer,
  desk_waiting_24h integer, desk_waiting_oldest_hours integer, desk_past_promise integer, measured_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with h as (
    select k.agent_id, k.hired_at, k.cohort, k.licensed, k.slack_joined_at, k.first_deal_at, d.last_dial,
      ss.last_session_at,
      greatest(
        ss.last_session_at,
        (select u.last_sign_in_at from auth.users u where u.id = k.user_id),
        d.last_dial,
        (select max(x.posted_at) from public.deals x
          where x.duplicate_of_deal_id is null
            and x.agent_id in (select xa.id from public.agents xa
                                where xa.id = k.agent_id or xa.canonical_agent_id = k.agent_id)),
        (select max(c.completed_at) from public.hub_course_progress c where c.user_id = k.user_id),
        (select max(o.completed_at) from public.onboarding_progress o where o.agent_id = k.agent_id)
      ) as last_present_at,
      exists (select from public.dialer_agent_logins l where l.user_id = k.user_id and l.active) as seat_is_on,
      r.open_help, r.waiting, r.oldest_waiting
    from galaxy_operations.v_keep_hires k
    left join lateral (
      select max(greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'UTC')) as last_session_at
      from auth.sessions s where s.user_id = k.user_id
    ) ss on true
    left join lateral (
      select max(c.created_at) as last_dial
      from public.dialer_agent_logins l
      join public.dialer_call_log c on c.dialer_user = l.dialer_user
      where l.user_id = k.user_id
    ) d on true
    left join lateral (
      select count(*)::integer as open_help,
             (count(*) filter (where q.assigned_to is null and q.created_at <= now() - interval '24 hours'))::integer as waiting,
             min(q.created_at) filter (where q.assigned_to is null and q.created_at <= now() - interval '24 hours') as oldest_waiting
      from public.support_requests q
      where q.created_by = k.user_id and q.status in ('open', 'in_progress')
    ) r on true
  )
  select coalesce(h.cohort, 'all'),
         count(*)::integer,
         (count(*) filter (where h.licensed))::integer,
         (count(*) filter (where h.last_present_at is not null))::integer,
         (count(*) filter (where h.last_present_at >= now() - interval '7 days'))::integer,
         (count(*) filter (where h.last_present_at >= now() - interval '14 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '7 days'
                             and h.last_present_at >= h.hired_at + interval '7 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '7 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '14 days'
                             and h.last_present_at >= h.hired_at + interval '14 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '14 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '30 days'
                             and h.last_present_at >= h.hired_at + interval '30 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '30 days'))::integer,
         (count(*) filter (where h.last_session_at is not null))::integer,
         (count(*) filter (where h.last_session_at >= now() - interval '14 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '7 days'
                             and h.last_session_at >= h.hired_at + interval '7 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '14 days'
                             and h.last_session_at >= h.hired_at + interval '14 days'))::integer,
         (count(*) filter (where h.hired_at <= now() - interval '30 days'
                             and h.last_session_at >= h.hired_at + interval '30 days'))::integer,
         (count(*) filter (where h.slack_joined_at is not null))::integer,
         (count(*) filter (where h.seat_is_on))::integer,
         (count(*) filter (where h.last_dial >= now() - interval '7 days'))::integer,
         (count(*) filter (where h.first_deal_at is not null))::integer,
         (count(*) filter (where h.open_help > 0))::integer,
         coalesce(sum(h.open_help), 0)::integer,
         coalesce(sum(h.waiting), 0)::integer,
         floor(extract(epoch from now() - min(h.oldest_waiting)) / 3600)::integer,
         case when grouping(h.cohort) = 1 then
           (select count(*)::integer from public.support_requests q
             where q.status in ('open', 'in_progress') and q.assigned_to is null
               and q.created_at <= now() - interval '24 hours') end,
         case when grouping(h.cohort) = 1 then
           (select floor(extract(epoch from now() - min(q.created_at)) / 3600)::integer from public.support_requests q
             where q.status in ('open', 'in_progress') and q.assigned_to is null
               and q.created_at <= now() - interval '24 hours') end,
         case when grouping(h.cohort) = 1 then
           (select count(*)::integer from public.support_requests q
             where q.status in ('open', 'in_progress') and q.answer_by < now()) end,
         now()
  from h
  group by grouping sets ((h.cohort), ())
  order by grouping(h.cohort), h.cohort
$$;
revoke all on function galaxy_operations.keep_scoreboard_compute() from public, anon, authenticated;

create or replace function public.keep_scoreboard()
returns table (
  cohort text, hires integer, licensed integer, ever_seen integer, present_7d integer, present_14d integer,
  kept_7d integer, kept_7d_of integer, kept_14d integer, kept_14d_of integer, kept_30d integer, kept_30d_of integer,
  session_ever_seen integer, session_present_14d integer,
  session_kept_7d integer, session_kept_14d integer, session_kept_30d integer,
  in_slack integer, seat_on integer, called_7d integer, first_deal integer,
  open_help_hires integer, open_help_requests integer, help_waiting_24h integer, help_waiting_oldest_hours integer,
  desk_waiting_24h integer, desk_waiting_oldest_hours integer, desk_past_promise integer, measured_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_sam(), false) then
    raise exception 'Owner only' using errcode = '42501';
  end if;
  return query select * from galaxy_operations.keep_scoreboard_compute();
end $$;
revoke all on function public.keep_scoreboard() from public, anon;
grant execute on function public.keep_scoreboard() to authenticated;

create or replace view public.v_keep_scoreboard with (security_invoker = on) as
select * from public.keep_scoreboard();
revoke all on public.v_keep_scoreboard from public, anon;
grant select on public.v_keep_scoreboard to authenticated;

-- Every column the scoreboard shows, one row per cohort per Phoenix day. The owner screen reads this.
create table if not exists public.keep_scoreboard_snapshots (
  snapshot_on date not null,
  cohort text not null,
  hires integer not null, licensed integer not null, ever_seen integer not null,
  present_7d integer not null, present_14d integer not null,
  kept_7d integer not null, kept_7d_of integer not null,
  kept_14d integer not null, kept_14d_of integer not null,
  kept_30d integer not null, kept_30d_of integer not null,
  session_ever_seen integer not null, session_present_14d integer not null,
  session_kept_7d integer not null, session_kept_14d integer not null, session_kept_30d integer not null,
  in_slack integer not null, seat_on integer not null, called_7d integer not null, first_deal integer not null,
  open_help_hires integer not null, open_help_requests integer not null,
  help_waiting_24h integer not null, help_waiting_oldest_hours integer,
  desk_waiting_24h integer, desk_waiting_oldest_hours integer, desk_past_promise integer,
  measured_at timestamptz not null,
  primary key (snapshot_on, cohort)
);
alter table public.keep_scoreboard_snapshots enable row level security;
revoke all on public.keep_scoreboard_snapshots from public, anon, authenticated;
grant select on public.keep_scoreboard_snapshots to authenticated;
grant all on public.keep_scoreboard_snapshots to service_role;
drop policy if exists keep_scoreboard_snapshots_owner_read on public.keep_scoreboard_snapshots;
create policy keep_scoreboard_snapshots_owner_read on public.keep_scoreboard_snapshots
  for select to authenticated using ((select public.is_sam()));

-- The first run of each Phoenix day is that day's record; a second run the same day changes nothing.
create or replace function galaxy_operations.keep_scoreboard_snapshot()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_rows integer;
begin
  insert into public.keep_scoreboard_snapshots (snapshot_on, cohort, hires, licensed, ever_seen, present_7d,
    present_14d, kept_7d, kept_7d_of, kept_14d, kept_14d_of, kept_30d, kept_30d_of,
    session_ever_seen, session_present_14d, session_kept_7d, session_kept_14d, session_kept_30d,
    in_slack, seat_on, called_7d, first_deal, open_help_hires, open_help_requests, help_waiting_24h, help_waiting_oldest_hours,
    desk_waiting_24h, desk_waiting_oldest_hours, desk_past_promise, measured_at)
  select (now() at time zone 'America/Phoenix')::date, c.cohort, c.hires, c.licensed, c.ever_seen, c.present_7d,
    c.present_14d, c.kept_7d, c.kept_7d_of, c.kept_14d, c.kept_14d_of, c.kept_30d, c.kept_30d_of,
    c.session_ever_seen, c.session_present_14d, c.session_kept_7d, c.session_kept_14d, c.session_kept_30d,
    c.in_slack, c.seat_on, c.called_7d, c.first_deal, c.open_help_hires, c.open_help_requests, c.help_waiting_24h,
    c.help_waiting_oldest_hours, c.desk_waiting_24h, c.desk_waiting_oldest_hours, c.desk_past_promise, c.measured_at
  from galaxy_operations.keep_scoreboard_compute() c
  on conflict (snapshot_on, cohort) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;
revoke all on function galaxy_operations.keep_scoreboard_snapshot() from public, anon, authenticated;

-- 10:41 UTC = 3:41 AM Phoenix, a minute no other job uses.
select cron.schedule('galaxy-keep-scoreboard-daily', '41 10 * * *',
  $job$select galaxy_operations.keep_scoreboard_snapshot()$job$);

-- ---------------------------------------------------------------------------------------------------
-- Answer desk
-- ---------------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, updated_at)
values ('keep_answer_desk_enabled', 'true', now())
on conflict (key) do nothing;

create or replace function galaxy_operations.keep_answer_desk_on()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select s.value from public.system_settings s where s.key = 'keep_answer_desk_enabled'), 'true') <> 'false'
$$;
revoke all on function galaxy_operations.keep_answer_desk_on() from public, anon, authenticated;

-- 5 PM Phoenix on the next weekday after the filing day: Friday, Saturday and Sunday filings are due Monday.
create or replace function galaxy_operations.help_answer_by(p_filed timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select ((x.d + case extract(isodow from x.d)::integer when 5 then 3 when 6 then 2 else 1 end) + time '17:00')
         at time zone 'America/Phoenix'
  from (select (p_filed at time zone 'America/Phoenix')::date as d) x
$$;
revoke all on function galaxy_operations.help_answer_by(timestamptz) from public, anon, authenticated;

create or replace function galaxy_operations.help_request_promise()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.resolved_by_rule := null;
  new.answer_by := case when galaxy_operations.keep_answer_desk_on() then galaxy_operations.help_answer_by(now()) end;
  return new;
end $$;
revoke all on function galaxy_operations.help_request_promise() from public, anon, authenticated;
drop trigger if exists help_request_promise on public.support_requests;
create trigger help_request_promise before insert on public.support_requests
  for each row execute function galaxy_operations.help_request_promise();

-- A failed acknowledgment must never stop a request from being filed.
create or replace function galaxy_operations.help_request_acknowledge()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.answer_by is null then
    return null;
  end if;
  begin
    insert into public.notifications (user_id, title, body, type, priority, link, metadata)
    values (new.created_by, 'We got your request',
            'Got it. Our team has your request. While you wait, keep going with your next step on Home. You will see the answer in Help, under Support Desk.',
            'support_request_received', 'normal', '/dashboard/help?tab=desk',
            jsonb_build_object('support_request_id', new.id));
  exception when others then
    raise warning 'help request % acknowledgment skipped: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function galaxy_operations.help_request_acknowledge() from public, anon, authenticated;
drop trigger if exists help_request_acknowledge on public.support_requests;
create trigger help_request_acknowledge after insert on public.support_requests
  for each row execute function galaxy_operations.help_request_acknowledge();

-- Resolves exactly what the owner's one-tap "Already enabled" would resolve, with the same checks as
-- galaxy_seat_requests(). Reads seats only; writes only the request, its note and an in-app notice.
create or replace function galaxy_operations.help_clear_dialer_seats()
returns integer language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare v_done integer := 0;
begin
  if not galaxy_operations.keep_answer_desk_on() then
    return 0;
  end if;
  -- dialer_seat_eval() reads every seat (about 200 ms), so it runs only when an open seat request
  -- belongs to someone whose seat row is already switched on.
  if not exists (
    select from public.support_requests s
    join public.dialer_agent_logins l on l.user_id = s.created_by
    where s.category = 'readymode' and s.subject = 'Get a Dialer'
      and s.status not in ('resolved', 'closed') and l.active and l.owner_switch
  ) then
    return 0;
  end if;

  -- Tells help_request_answered that this resolve already carries the rule's own notice.
  perform set_config('keep.rule_resolving', 'on', true);
  with seats_on as materialized (
    select e.user_id from galaxy_operations.dialer_seat_eval() e where e.active and e.block is null
  ), ready as (
    select s.id, s.created_by
    from public.support_requests s
    join public.dialer_agent_logins l on l.user_id = s.created_by
    join seats_on o on o.user_id = s.created_by
    cross join lateral (
      select a.id, a.status, a.is_deactivated, a.is_inactive
      from public.agents a
      where a.user_id = s.created_by
      order by (a.canonical_agent_id is null) desc, a.created_at
      limit 1
    ) a
    where s.category = 'readymode' and s.subject = 'Get a Dialer'
      and s.status not in ('resolved', 'closed')
      and a.status::text = 'active' and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
      and not public.fn_user_login_blocked(s.created_by) and not public.fn_user_is_suspended(s.created_by)
      and not public.fn_agent_is_suspended(a.id)
      and l.owner_switch and l.active
      and not galaxy_operations.lead_under_review(s.created_by)
      and coalesce(l.off_reason, '') in ('', 'unpaid', 'first_week_no_sale', 'seven_days_no_sale', 'no_sale_yesterday')
      and coalesce(cardinality(l.campaigns), 0) > 0 and not ('GXTEST' = any(l.campaigns))
    for update of s skip locked
  ), resolved as (
    update public.support_requests s
       set status = 'resolved',
           resolution_note = 'Your dialer seat is on. Open Galaxy Dialer from the menu.',
           resolved_at = now(),
           resolved_by_rule = 'dialer_seat_on',
           updated_at = now()
      from ready r
     where s.id = r.id and s.status not in ('resolved', 'closed')
    returning s.id, s.created_by
  ), told as (
    insert into public.notifications (user_id, title, body, type, priority, link, metadata)
    select r.created_by, 'Your dialer seat is on', 'Your dialer seat is on. Open Galaxy Dialer from the menu.',
           'support_request_resolved', 'normal', '/dashboard/dialer', jsonb_build_object('support_request_id', r.id)
    from resolved r
    returning 1
  )
  select count(*) into v_done from resolved;
  perform set_config('keep.rule_resolving', '', true);
  return v_done;
end $$;
revoke all on function galaxy_operations.help_clear_dialer_seats() from public, anon, authenticated;

-- Close the loop: a person resolved or closed it, so the person who filed it is told the answer.
create or replace function galaxy_operations.help_request_answered()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.created_by is null or not galaxy_operations.keep_answer_desk_on()
     or coalesce(current_setting('keep.rule_resolving', true), '') = 'on' then
    return null;
  end if;
  begin
    insert into public.notifications (user_id, title, body, type, priority, link, metadata)
    values (new.created_by, 'Your request has an answer',
            left(coalesce(nullif(trim(new.resolution_note), ''),
                          case when new.status = 'closed' then 'Your request is closed.' else 'Your request is done.' end), 400)
              || ' See it in Help, under Support Desk.',
            'support_request_answered', 'normal', '/dashboard/help?tab=desk',
            jsonb_build_object('support_request_id', new.id, 'status', new.status));
  exception when others then
    raise warning 'help request % answer notice skipped: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function galaxy_operations.help_request_answered() from public, anon, authenticated;
drop trigger if exists help_request_answered on public.support_requests;
create trigger help_request_answered after update of status on public.support_requests
  for each row when (old.status not in ('resolved', 'closed') and new.status in ('resolved', 'closed'))
  execute function galaxy_operations.help_request_answered();

-- Seat rule every 15 minutes, at minute 12 (no other quarter-hour job uses it).
select cron.schedule('galaxy-help-seat-rule', '12-59/15 * * * *',
  $job$select galaxy_operations.help_clear_dialer_seats()$job$);

-- Tonight's numbers go on record now. A failure here must not fail the deploy; the 3:41 AM job retries.
do $first_snapshot$
begin
  perform galaxy_operations.keep_scoreboard_snapshot();
exception when others then
  raise warning 'first keep scoreboard snapshot skipped: %', sqlerrm;
end $first_snapshot$;

commit;
