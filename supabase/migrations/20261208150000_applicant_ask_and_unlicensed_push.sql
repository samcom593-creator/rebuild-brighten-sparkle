-- Applicant ask-bot + #unlicensed push (Sam, 2026-12-08: "pushing unlicensed recruits in
-- that Slack, new agent testimonials, the numbers, emails through the check-in list with
-- an ask-questions bot").
--
-- 1. fn_new_agent_wins(): ONE source for "licensed and already writing" lines. The Slack
--    digest, the afternoon push, the ladder emails and the /status ask panel all quote it,
--    so a number shown to a recruit is always the same verified number.
-- 2. galaxy_recruit_testimonials: short hand-cleaned quotes from content_clips testimonials
--    (source_clip_id kept). Raw transcripts are never posted automatically.
-- 3. applicant_questions: every question asked on /status, the answer given, and whether
--    it went to recruiting staff. Service role only.
-- 4. #unlicensed morning digest: the "Nobody moved a step" scold is replaced with a push;
--    adds new-licensed count, wins and a rotating quote.
-- 5. #unlicensed afternoon push (weekdays 1 PM Phoenix), same guard and run log.

-- 1 ─────────────────────────────────────────────────────────────────────────────
create or replace function public.fn_new_agent_wins(p_limit integer default 3)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  -- Producers licensed in the last 90 days who are already writing. First name, days and
  -- their own posted dollars only (personal production keeps its units; no client data).
  select coalesce(jsonb_agg(w order by w.alp desc), '[]'::jsonb)
  from (
    select split_part(coalesce(nullif(btrim(ag.display_name), ''), 'A teammate'), ' ', 1) as first_name,
           ((now() at time zone 'America/Phoenix')::date - (ag.licensed_at at time zone 'America/Phoenix')::date) as days,
           round(sum(m.annual_premium))::bigint as alp
    from public.agents ag
    join public.mat_production_unified m on m.agent_id = ag.id
    where ag.licensed_at >= now() - interval '90 days'
      and ag.license_status::text = 'licensed'
      and ag.status::text = 'active'
      and coalesce(ag.is_deactivated, false) = false
      and coalesce(ag.is_inactive, false) = false
      and m.posted_date >= (ag.licensed_at at time zone 'America/Phoenix')::date
      and lower(coalesce(m.status, '')) not in
          ('lapsed', 'cancelled', 'canceled', 'charged_back', 'chargeback', 'withdrawn', 'not_taken', 'declined', 'terminated')
      and not public.fn_agent_is_roster_excluded(ag.id)
    group by ag.id, ag.display_name, ag.licensed_at
    having sum(m.annual_premium) > 0
    order by sum(m.annual_premium) desc
    limit greatest(1, least(coalesce(p_limit, 3), 10))
  ) w;
$$;
revoke all on function public.fn_new_agent_wins(integer) from public, anon, authenticated;
grant execute on function public.fn_new_agent_wins(integer) to service_role;

-- 2 ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.galaxy_recruit_testimonials (
  id uuid primary key default gen_random_uuid(),
  quote text not null check (length(quote) between 8 and 240),
  attribution text not null,
  source_clip_id uuid,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.galaxy_recruit_testimonials enable row level security;
revoke all on public.galaxy_recruit_testimonials from anon, authenticated;

insert into public.galaxy_recruit_testimonials (quote, attribution, source_clip_id, sort)
select v.quote, v.attribution, v.clip, v.sort
from (values
  ('One year. Over a hundred thousand in AP.', 'Galaxy agent, on a team call', 'c669ffc1-30c3-4584-91bb-6ed7d15e8d52'::uuid, 1),
  ('$19,000 inside of a single week. I just get up and get after it.', 'Galaxy agent, on a team call', '36c5d2bf-ebff-45a4-b950-e693eff6056a'::uuid, 2),
  ('I''m getting paid out tomorrow. Shout out to the team.', 'John, Galaxy agent', '2d193993-e37e-4112-bbd2-952e1935c090'::uuid, 3)
) as v(quote, attribution, clip, sort)
where not exists (select 1 from public.galaxy_recruit_testimonials t where t.source_clip_id = v.clip);

create or replace function public.fn_recruit_testimonial_of_day()
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select format('“%s” — %s', t.quote, t.attribution)
  from (
    select quote, attribution, row_number() over (order by sort, created_at) - 1 as i, count(*) over () as n
    from public.galaxy_recruit_testimonials where active
  ) t
  where t.i = (extract(doy from now() at time zone 'America/Phoenix')::int % t.n)
  limit 1;
$$;
revoke all on function public.fn_recruit_testimonial_of_day() from public, anon, authenticated;
grant execute on function public.fn_recruit_testimonial_of_day() to service_role;

-- 3 ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.applicant_questions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  question text not null,
  answer text,
  needs_human boolean not null default false,
  escalated_at timestamptz,
  stage_key text,
  model text,
  created_at timestamptz not null default now()
);
create index if not exists applicant_questions_app_created_idx
  on public.applicant_questions (application_id, created_at desc);
create index if not exists applicant_questions_needs_human_idx
  on public.applicant_questions (created_at desc) where needs_human;
alter table public.applicant_questions enable row level security;
revoke all on public.applicant_questions from anon, authenticated;
-- Staff read (recruiting floor sees what applicants are stuck on).
drop policy if exists applicant_questions_admin_read on public.applicant_questions;
create policy applicant_questions_admin_read on public.applicant_questions
  for select to authenticated using (public.has_role(auth.uid(), 'admin'));
grant select on public.applicant_questions to authenticated;

-- 4 ─────────────────────────────────────────────────────────────────────────────
-- Shared pieces of both #unlicensed posts.
create or replace function public.fn_unlicensed_wins_lines(p_limit integer default 3)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(string_agg(format('   • *%s* got licensed %s days ago and has already written *%s*',
                    w->>'first_name', w->>'days', to_char((w->>'alp')::numeric, 'FM$999,999,990')), chr(10)), '')
  from jsonb_array_elements(public.fn_new_agent_wins(p_limit)) w;
$$;
revoke all on function public.fn_unlicensed_wins_lines(integer) from public, anon, authenticated;

create or replace function public.fn_unlicensed_slack_digest()
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  c_licensing_call constant text := 'https://galaxyfinancial.org/booking/licensing-call';
  v_call text;
  v_proofs integer := 0;
  v_milestones integer := 0;
  v_moved integer := 0;
  v_course_last timestamptz;
  v_tracking_stale boolean;
  v_lines text := '';
  v_counts text := '';
  v_total60 integer := 0;
  v_new7 integer := 0;
  v_new_licensed integer := 0;
  v_wins text;
  v_quote text;
  r record;
begin
  -- Licensing questions call. Never the post-hire onboarding call and never a
  -- licensed-track call: an unlicensed recruit routed there skips the course.
  select nullif(btrim(value), '') into v_call
    from public.system_settings where key = 'licensing_support_call_url' limit 1;
  v_call := replace(coalesce(v_call, ''), '"', '');
  if v_call = '' or v_call !~* '^https://'
     or v_call ~* '(licensed-prospect|onboarding-call|1on1)' then
    v_call := c_licensing_call;
  end if;

  select count(*) into v_proofs
    from public.licensing_course_proofs where submitted_at >= now() - interval '24 hours';
  select count(*) into v_milestones
    from public.licensing_milestone_events where created_at >= now() - interval '24 hours';
  v_moved := v_proofs + v_milestones;

  if v_proofs > 0 then
    v_lines := v_lines || format('   • %s × course receipt uploaded%s', v_proofs, chr(10));
  end if;
  for r in
    select milestone_type, count(*) as n
    from public.licensing_milestone_events
    where created_at >= now() - interval '24 hours'
    group by milestone_type order by count(*) desc limit 6
  loop
    v_lines := v_lines || format('   • %s × %s%s', r.n, replace(r.milestone_type, '_', ' '), chr(10));
  end loop;

  select max(created_at) into v_course_last
    from public.licensing_milestone_events
   where milestone_type in ('enrolled_course', 'course_halfway', 'completed_course');
  v_tracking_stale := v_course_last is null or v_course_last < now() - interval '7 days';

  for r in
    select coalesce(a.license_progress::text, 'not started') as stage,
           count(*) as n,
           count(*) filter (where a.created_at >= now() - interval '7 days') as n7
    from public.applications a
    where a.created_at >= now() - interval '60 days'
      and a.terminated_at is null and a.contracted_at is null and a.closed_at is null
      and coalesce(a.license_status::text, '') <> 'licensed'
      and coalesce(a.is_duplicate, false) = false
    group by 1 order by count(*) desc
  loop
    v_counts := v_counts || format('   • %s — %s%s', r.n, replace(r.stage, '_', ' '), chr(10));
    v_total60 := v_total60 + r.n;
    v_new7 := v_new7 + r.n7;
  end loop;

  -- New licensed agents who joined the team in the last 30 days (a count, no names).
  select count(*) into v_new_licensed
    from public.agents ag
   where ag.created_at >= now() - interval '30 days'
     and ag.license_status::text = 'licensed'
     and coalesce(ag.is_deactivated, false) = false
     and not public.fn_agent_is_roster_excluded(ag.id);

  v_wins := public.fn_unlicensed_wins_lines(3);
  v_quote := public.fn_recruit_testimonial_of_day();

  return format(
    '*:rocket: Get licensed, get paid — %s*%s%s%s%s%s%s%s',
    to_char(v_today, 'Mon DD'),
    chr(10) || chr(10),
    case
      when v_moved > 0
        then format(':fire: *%s %s forward in the last 24 hours.* Get yours on the board today.%s%s%s',
                    v_moved, case when v_moved = 1 then 'step' else 'steps' end, chr(10), v_lines, chr(10))
      when v_tracking_stale
        then ':dart: *New day, new step.* Bought the course or finished a section? Mark it on your status page so the whole room sees you move.' || chr(10) || chr(10)
      else ':dart: *New day, new step.* Pick ONE today: a course section, a practice test, or booking your exam. Then mark it on your status page.' || chr(10) || chr(10)
    end,
    case when v_wins <> ''
      then '*:moneybag: New agents getting paid right now*' || chr(10) || v_wins || chr(10) || chr(10)
      else '' end,
    case when v_quote is not null then '> ' || v_quote || chr(10) || chr(10) else '' end,
    case when v_new_licensed > 0
      then format(':chart_with_upwards_trend: *%s new licensed agents joined the team in the last 30 days.* The next one is you.%s%s', v_new_licensed, chr(10), chr(10))
      else '' end,
    format('*%s working toward a license right now, %s new this week*%s', v_total60, v_new7, chr(10))
      || coalesce(nullif(v_counts, ''), '   • nobody yet' || chr(10)) || chr(10),
    format(':robot_face: *Stuck on a step?* Open your status page (the link in your Galaxy emails) and ask the assistant, any time. Or book a licensing call: %s', v_call)
  );
end;
$function$;

-- 5 ─────────────────────────────────────────────────────────────────────────────
create or replace function public.fn_unlicensed_slack_push()
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_day_start timestamptz := date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix';
  v_moved integer := 0;
  v_wins jsonb := public.fn_new_agent_wins(5);
  v_n integer;
  v_win jsonb;
  v_quote text := public.fn_recruit_testimonial_of_day();
  v_call text := 'https://galaxyfinancial.org/booking/licensing-call';
begin
  select (select count(*) from public.licensing_course_proofs where submitted_at >= v_day_start)
       + (select count(*) from public.licensing_milestone_events where created_at >= v_day_start)
    into v_moved;
  v_n := jsonb_array_length(v_wins);
  if v_n > 0 then
    v_win := v_wins -> (extract(doy from now() at time zone 'America/Phoenix')::int % v_n);
  end if;

  return concat_ws(chr(10),
    '*:alarm_clock: Afternoon check-in: did you move today?*',
    '',
    case when v_moved > 0
      then format(':fire: *%s %s taken today already.* Get yours on the board before tonight.', v_moved, case when v_moved = 1 then 'step' else 'steps' end)
      else ':rotating_light: *The day''s not over.* One course section, one practice test, or book your exam. Then mark it on your status page.' end,
    '',
    case when v_win is not null
      then format(':moneybag: *%s* got licensed %s days ago and has already written *%s*. That''s where this road goes.',
                  v_win->>'first_name', v_win->>'days', to_char((v_win->>'alp')::numeric, 'FM$999,999,990')) end,
    case when v_quote is not null then '> ' || v_quote end,
    '',
    format(':robot_face: *Stuck?* Your status page (link in your Galaxy emails) has an assistant that answers 24/7. Or book a licensing call: %s', v_call)
  );
end;
$function$;

revoke all on function public.fn_unlicensed_slack_push() from public, anon, authenticated;
revoke all on function public.fn_unlicensed_slack_digest() from public, anon, authenticated;

-- The poster takes a kind; the existing cron's bare call keeps posting the digest.
drop function if exists public.fn_post_unlicensed_digest();
create or replace function public.fn_post_unlicensed_digest(p_kind text default 'digest')
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_req bigint;
  v_channel text;
  v_n int;
  v_text text;
begin
  select count(*), min(channel_name)
    into v_n, v_channel
    from public.messaging_destinations
   where purpose = 'general_unlicensed' and is_enabled;

  if v_n <> 1 then
    insert into public.automation_run_log(job_name, status, error, created_at)
    values ('unlicensed_slack_digest', 'error',
            'expected 1 enabled messaging_destinations row with purpose general_unlicensed, found ' || v_n,
            now());
    return;
  end if;

  v_text := case when p_kind = 'push' then public.fn_unlicensed_slack_push()
                 else public.fn_unlicensed_slack_digest() end;

  select net.http_post(
    url := 'https://xrzweoneiieddzxogewk.supabase.co/functions/v1/slack-announce',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='apex_bot_token' limit 1),
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object('channel', v_channel, 'text', v_text),
    timeout_milliseconds := 30000
  ) into v_req;

  -- Dispatch only; fn_settle_unlicensed_digest reads the settled response.
  insert into public.automation_run_log(job_name, status, error, created_at)
  values ('unlicensed_slack_digest', 'dispatched',
          'request_id=' || v_req::text || ' channel=' || v_channel, now());
exception when others then
  insert into public.automation_run_log(job_name, status, error, created_at)
  values ('unlicensed_slack_digest', 'error', p_kind || ': ' || sqlerrm, now());
end;
$function$;
revoke all on function public.fn_post_unlicensed_digest(text) from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'apex-unlicensed-slack-push';
  -- 20:00 UTC = 1 PM Phoenix (no DST) = 3 PM CT / 4 PM ET in winter.
  perform cron.schedule('apex-unlicensed-slack-push', '0 20 * * 1-5',
    $cron$ select public.fn_post_unlicensed_digest('push'); $cron$);
end $$;
