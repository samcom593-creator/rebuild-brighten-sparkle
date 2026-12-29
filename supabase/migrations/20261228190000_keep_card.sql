-- MP-316 The Keep, night 0 item 4: the home-screen card (part 1), first slice.
--
-- One server call per user. public.keep_card() answers the signed-in hire's own card: one next step,
-- the huddle setting, their person, where they stand, and their open help request with its answer.
-- It extends public.apex_agent_onboarding_roadmap(p_agent_id): Slack, contracting and first deal keep
-- the done states that function already owns, so there is one source for each fact.
--
-- Safe by default:
--   * system_settings.keep_card_enabled ships 'false'. Off, the function answers {"show": false} and
--     every screen renders exactly what it rendered before this migration.
--   * It reads only the caller's own rows. It never calls dialer_seat_eval, galaxy_my_dialer_billing or
--     fn_starter_pack_candidates.
--   * It sends nothing: no notification, email, text or outbox row.
--   * public.keep_pick_state(text) is the only writer. It saves the caller's own licensing state and
--     nothing else, under apex.xcel_backfill so no licensing milestone or message follows.
--
-- Not in this slice (the pull request lists them): the self-report taps, the call-ask stops, the
-- "I finished MGN" row, the person button, and the work-days question.

insert into public.system_settings(key, value)
values ('keep_card_enabled', 'false')
on conflict (key) do nothing;

create or replace function galaxy_operations.keep_card_on()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce((select lower(trim(s.value)) = 'true' from public.system_settings s where s.key = 'keep_card_enabled'), false)
$$;
revoke all on function galaxy_operations.keep_card_on() from public, anon, authenticated;

-- Short date for card lines, in Phoenix time: "Dec 28".
create or replace function galaxy_operations.keep_day(p_at timestamptz)
returns text
language sql
stable
set search_path to 'public'
as $$
  select case when p_at is null then null
              else trim(to_char(p_at at time zone 'America/Phoenix', 'Mon')) || ' ' || extract(day from p_at at time zone 'America/Phoenix')::int::text end
$$;
revoke all on function galaxy_operations.keep_day(timestamptz) from public, anon, authenticated;

create or replace function public.keep_card()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_agent public.agents%rowtype;
  v_app record;
  v_req record;
  v_person record;
  v_road jsonb;
  v_day integer;
  v_window_end integer;
  v_licensed boolean;
  v_first_name text;
  v_state text;
  v_has_row boolean := false;
  v_lp text;
  v_exam_date date;
  v_app_first boolean;
  v_fp_required boolean;
  v_course_required boolean;
  v_course_started boolean;
  v_course_done boolean;
  v_exam_done boolean;
  v_fp_done boolean;
  v_applied boolean;
  v_slack boolean;
  v_video boolean;
  v_contracting boolean;
  v_first_deal boolean;
  v_lessons integer := 0;
  v_lessons_done boolean := false;
  v_seat_user text;
  v_dialed boolean := false;
  v_intake_at timestamptz;
  v_slack_url text;
  v_course_url text;
  v_huddle text;
  v_steps jsonb := '[]'::jsonb;
  v_next jsonb;
  v_today jsonb;
  v_step jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in to see your card' using errcode = '42501';
  end if;
  if not galaxy_operations.keep_card_on() then
    return jsonb_build_object('show', false, 'reason', 'off');
  end if;

  -- The caller's own live row, and only if it is a Keep hire (the one shared filter from #558).
  select a.* into v_agent
    from public.agents a
    join galaxy_operations.v_keep_hires k on k.agent_id = a.id
   where a.user_id = v_uid
   order by a.created_at
   limit 1;
  if not found then
    return jsonb_build_object('show', false, 'reason', 'not_keep_hire');
  end if;
  if galaxy_operations.workspace_membership(v_uid) is null then
    return jsonb_build_object('show', false, 'reason', 'not_admitted');
  end if;

  v_licensed := v_agent.license_status::text = 'licensed';
  v_day := ((now() at time zone 'America/Phoenix')::date - (v_agent.created_at at time zone 'America/Phoenix')::date);

  -- Keep window: day 0 to 60. A hire unlicensed at hire stays until 30 days after the license, capped at day 150.
  if not v_licensed then
    v_window_end := 150;
  elsif v_agent.licensed_at is not null and v_agent.licensed_at > v_agent.created_at + interval '1 day' then
    v_window_end := least(150, greatest(60,
      ((v_agent.licensed_at at time zone 'America/Phoenix')::date - (v_agent.created_at at time zone 'America/Phoenix')::date) + 30));
  else
    v_window_end := 60;
  end if;
  if v_day > v_window_end then
    return jsonb_build_object('show', false, 'reason', 'past_window');
  end if;

  v_first_name := split_part(coalesce(nullif(trim(v_agent.display_name), ''),
    (select nullif(trim(p.full_name), '') from public.profiles p where p.user_id = v_uid limit 1), ''), ' ', 1);

  -- One source per fact: Slack, contracting and first deal come from the roadmap this card extends.
  v_road := public.apex_agent_onboarding_roadmap(v_agent.id);
  select coalesce(bool_or(s->>'status' = 'complete') filter (where s->>'key' = 'slack'), false),
         coalesce(bool_or(s->>'status' = 'complete') filter (where s->>'key' = 'contracting'), false),
         coalesce(bool_or(s->>'status' = 'complete') filter (where s->>'key' = 'first_deal'), false)
    into v_slack, v_contracting, v_first_deal
    from jsonb_array_elements(coalesce(v_road->'steps', '[]'::jsonb)) s;

  select nullif(trim(value), '') into v_slack_url from public.system_settings where key = 'slack_community_invite_url';
  select nullif(trim(value), '') into v_course_url from public.system_settings where key = 'training_course_url';
  select value into v_huddle from public.system_settings where key = 'team_huddle';

  -- Their application, when the hire came through one.
  select ap.id, upper(nullif(trim(ap.state), '')) as state, ap.license_progress::text as lp, ap.test_scheduled_date,
         ap.course_started_at, ap.course_purchased_at, ap.exam_passed_at, ap.fingerprints_submitted_at, ap.fingerprint_done
    into v_app
    from public.applications ap
   where ap.id = v_agent.source_application_id;

  v_state := coalesce(case when v_app.state ~ '^[A-Z]{2}$' then v_app.state end,
                      case when upper(v_agent.metadata->>'keep_state') ~ '^[A-Z]{2}$' then upper(v_agent.metadata->>'keep_state') end);
  v_lp := coalesce(v_app.lp, v_agent.license_progress::text, 'unlicensed');
  -- With no application the booked date is kept on their own row (keep_self_report writes it).
  v_exam_date := case when v_app.id is not null then v_app.test_scheduled_date
                      when v_agent.metadata->>'keep_exam_date' ~ '^\d{4}-\d{2}-\d{2}$' then (v_agent.metadata->>'keep_exam_date')::date end;

  -- ---------------------------------------------------------------- unlicensed steps
  if not v_licensed then
    v_steps := v_steps || jsonb_build_object('key', 'slack', 'label', 'Join the team Slack', 'done', v_slack);
    v_steps := v_steps || jsonb_build_object('key', 'state', 'label', 'Pick your state', 'done', v_state is not null);

    select true, coalesce(r.fingerprint_required, false), coalesce(r.course_required, true)
      into v_has_row, v_fp_required, v_course_required
      from public.licensing_state_requirements r
     where r.state = v_state and r.is_active;
    v_has_row := coalesce(v_has_row, false);
    v_fp_required := coalesce(v_fp_required, false);
    v_course_required := coalesce(v_course_required, true);
    v_app_first := v_state in ('AZ', 'CA', 'GA', 'PA');

    v_course_done := v_lp in ('finished_course', 'test_scheduled', 'failed_test', 'passed_test', 'exam_passed',
                              'fingerprints_done', 'waiting_fingerprints', 'waiting_on_license', 'licensed');
    v_course_started := v_course_done or v_lp = 'course_purchased'
                        or v_app.course_started_at is not null or v_app.course_purchased_at is not null;
    v_exam_done := v_app.exam_passed_at is not null
                   or v_lp in ('passed_test', 'exam_passed', 'fingerprints_done', 'waiting_fingerprints', 'waiting_on_license', 'licensed');
    if not v_fp_required then
      v_fp_done := true;
      v_applied := v_lp in ('waiting_on_license', 'waiting_fingerprints', 'fingerprints_done');
    elsif v_app_first then
      v_applied := v_lp in ('waiting_fingerprints', 'waiting_on_license');
      v_fp_done := v_lp = 'waiting_on_license' or coalesce(v_app.fingerprint_done, false) or v_app.fingerprints_submitted_at is not null;
    else
      v_fp_done := v_lp in ('fingerprints_done', 'waiting_on_license') or coalesce(v_app.fingerprint_done, false)
                   or v_app.fingerprints_submitted_at is not null;
      v_applied := v_lp = 'waiting_on_license';
    end if;

    v_steps := v_steps || jsonb_build_object('key', 'course',
      'label', case when v_course_started then 'Finish your course' else 'Start your course' end,
      'done', v_course_done, 'optional', v_has_row and not v_course_required);
    if v_has_row then
      v_steps := v_steps || jsonb_build_object('key', 'exam', 'label', 'Pass your state exam', 'done', v_exam_done);
      if v_fp_required and not v_app_first then
        v_steps := v_steps || jsonb_build_object('key', 'fingerprints', 'label', 'Get fingerprinted', 'done', v_fp_done);
      end if;
      v_steps := v_steps || jsonb_build_object('key', 'application', 'label', 'Apply for your license', 'done', v_applied);
      if v_fp_required and v_app_first then
        v_steps := v_steps || jsonb_build_object('key', 'fingerprints', 'label', 'Get fingerprinted', 'done', v_fp_done);
      end if;
      v_steps := v_steps || jsonb_build_object('key', 'license', 'label', 'Get your license', 'done', false);
    else
      v_steps := v_steps || jsonb_build_object('key', 'state_steps', 'label', 'Get your state''s steps', 'done', false);
    end if;
  end if;

  -- ---------------------------------------------------------------- licensed steps
  if v_licensed then
    select g.watched_welcome_video is not null into v_video
      from public.getting_started_progress g where g.agent_id = v_agent.id limit 1;
    v_video := coalesce(v_video, false);
    v_lessons := coalesce(galaxy_operations.free_sales_passed_count(v_uid), 0);
    v_lessons_done := coalesce(galaxy_operations.free_sales_course_completed(v_uid), false);
    select l.dialer_user into v_seat_user from public.dialer_agent_logins l where l.user_id = v_uid and l.active limit 1;
    if v_seat_user is not null then
      v_dialed := exists (select 1 from public.dialer_call_log c where c.dialer_user = v_seat_user limit 1);
    end if;
    select min(ci.created_at) into v_intake_at from public.contracting_intakes ci where ci.agent_id = v_agent.id;

    v_steps := v_steps
      || jsonb_build_object('key', 'slack', 'label', 'Join the team Slack', 'done', v_slack)
      || jsonb_build_object('key', 'video', 'label', 'Watch the onboarding video', 'done', v_video)
      || jsonb_build_object('key', 'contracting', 'label', 'Send your contracting form', 'done', v_contracting or v_intake_at is not null)
      || jsonb_build_object('key', 'lessons', 'label', 'Finish the six sales lessons', 'done', v_lessons_done)
      || jsonb_build_object('key', 'dialer', 'label', 'Make your first dialer call', 'done', v_dialed)
      || jsonb_build_object('key', 'first_deal', 'label', 'Post your first deal', 'done', v_first_deal);
  end if;

  -- The next step is the first one not done; an optional course never holds the line.
  select s into v_step
    from jsonb_array_elements(v_steps) with ordinality as t(s, n)
   where not (s->>'done')::boolean and not coalesce((s->>'optional')::boolean, false)
   order by n
   limit 1;

  v_next := case v_step->>'key'
    when 'slack' then jsonb_build_object('key', 'slack', 'kind', 'slack',
      'line', 'Join the team Slack. 2 minutes.', 'button', 'Join Slack', 'url', v_slack_url)
    when 'state' then jsonb_build_object('key', 'state', 'kind', 'pick_state',
      'line', 'Pick the state you will be licensed in.', 'button', 'Save my state')
    when 'course' then jsonb_build_object('key', 'course', 'kind', 'link',
      'line', case when v_course_started then 'Keep going on your pre-licensing course.' else 'Start your pre-licensing course.' end,
      'button', 'Open the course',
      'url', coalesce((select nullif(trim(r.course_url), '') from public.licensing_state_requirements r where r.state = v_state and r.is_active), v_course_url))
    when 'exam' then jsonb_build_object('key', 'exam', 'kind', 'link',
      'line', case when v_lp = 'failed_test' then 'Book your exam again.'
                   when v_lp = 'test_scheduled' and v_exam_date is not null
                     then 'Your exam is booked for ' || trim(to_char(v_exam_date, 'Mon')) || ' ' || extract(day from v_exam_date)::int || '.'
                   else 'Book your state exam.' end,
      'button', 'Open exam booking',
      'url', (select nullif(trim(r.exam_schedule_url), '') from public.licensing_state_requirements r where r.state = v_state and r.is_active))
    when 'fingerprints' then jsonb_build_object('key', 'fingerprints', 'kind', 'link',
      'line', 'Get fingerprinted.', 'button', 'Open fingerprint booking',
      'url', (select nullif(trim(r.fingerprint_url), '') from public.licensing_state_requirements r where r.state = v_state and r.is_active))
    when 'application' then jsonb_build_object('key', 'application', 'kind', 'link',
      'line', 'Apply for your state license.', 'button', 'Open the application',
      'url', (select nullif(trim(r.license_apply_url), '') from public.licensing_state_requirements r where r.state = v_state and r.is_active))
    when 'license' then jsonb_build_object('key', 'license', 'kind', 'wait',
      'line', 'The state has your application. Nothing you need to do.')
    when 'state_steps' then jsonb_build_object('key', 'state_steps', 'kind', 'help',
      'line', 'Tap Get my state''s steps and our team gets your request.', 'button', 'Get my state''s steps',
      'help_category', 'licensing_training', 'help_subject', 'Send me the licensing steps for ' || v_state)
    when 'video' then jsonb_build_object('key', 'video', 'kind', 'link',
      'line', 'Watch the onboarding video.', 'button', 'Watch the video', 'url', '/welcome')
    when 'contracting' then jsonb_build_object('key', 'contracting', 'kind', 'link',
      'line', 'Send your contracting form.', 'button', 'Start contracting', 'url', '/dashboard/contracting-profile')
    when 'lessons' then jsonb_build_object('key', 'lessons', 'kind', 'link',
      'line', 'Finish the six sales lessons. ' || least(v_lessons, 6) || ' of 6 done.', 'button', 'Open the lessons', 'url', '/dashboard/training/sales-course')
    when 'dialer' then case
      when v_seat_user is null then jsonb_build_object('key', 'dialer', 'kind', 'link',
        'line', 'Your dialer seat is not on yet. Only Sam switches a seat on. Open the dialer page to see where yours stands.',
        'button', 'Open the dialer page', 'url', '/dashboard/dialer')
      else jsonb_build_object('key', 'dialer', 'kind', 'link',
        'line', 'Make your first dialer call. The dialer needs Chrome on a computer.', 'button', 'Open the dialer', 'url', '/dashboard/dialer',
        'no_computer', true)
      end
    when 'first_deal' then jsonb_build_object('key', 'first_deal', 'kind', 'link',
      'line', 'Post your first deal.', 'button', 'Post a deal', 'url', '/dashboard/production')
    else null end;

  -- A wait step always carries something to do today.
  if v_next->>'kind' = 'wait' then
    v_today := jsonb_build_object('line', 'Today: get a head start on the six sales lessons.', 'button', 'Open the lessons', 'url', '/dashboard/training/sales-course');
  end if;

  -- Their person: recruiter, else manager. A human who signed in within 7 days, and never an owner login.
  select pa.id, split_part(coalesce(nullif(trim(pa.display_name), ''), ''), ' ', 1) as first_name into v_person
    from (values (1, v_agent.recruiter_agent_id), (2, v_agent.manager_id)) as c(rank, agent_id)
    join public.agents pa on pa.id = c.agent_id
   where pa.id <> v_agent.id
     and pa.user_id is not null
     and pa.user_id <> all (array['71826bba-5577-4810-a226-1f6f2ad5288a'::uuid, '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid])
     and nullif(trim(pa.display_name), '') is not null
     and exists (select 1 from auth.sessions s
                  where s.user_id = pa.user_id
                    and greatest(s.created_at, s.updated_at, s.refreshed_at::timestamptz) > now() - interval '7 days')
   order by c.rank
   limit 1;

  -- Their newest help request and its answer.
  select sr.id, sr.subject, sr.status, sr.created_at, sr.resolved_at, nullif(trim(sr.resolution_note), '') as note
    into v_req
    from public.support_requests sr
   where sr.created_by = v_uid
     and (sr.status not in ('resolved', 'closed') or sr.resolved_at > now() - interval '7 days')
   order by (sr.status not in ('resolved', 'closed')) desc, sr.created_at desc
   limit 1;

  return jsonb_build_object(
    'show', true,
    -- One line, not the full card, once a first deal is posted and day 30 has passed.
    'mode', case when v_first_deal and v_day >= 30 then 'line' else 'card' end,
    'first_name', nullif(v_first_name, ''),
    'day', v_day,
    'licensed', v_licensed,
    'state', v_state,
    'state_has_steps', v_has_row,
    'next', v_next,
    'today', v_today,
    'steps', v_steps,
    'huddle', v_huddle,
    'slack_url', v_slack_url,
    'in_slack', v_slack,
    'person', case when v_person.id is null then null else jsonb_build_object('first_name', v_person.first_name) end,
    'request', case when v_req.id is null then null else jsonb_build_object(
      'id', v_req.id, 'subject', v_req.subject, 'open', v_req.status not in ('resolved', 'closed'),
      'sent_on', galaxy_operations.keep_day(v_req.created_at),
      'answered_on', galaxy_operations.keep_day(v_req.resolved_at), 'answer', v_req.note) end
  );
end;
$function$;

revoke all on function public.keep_card() from public, anon;
grant execute on function public.keep_card() to authenticated;
comment on function public.keep_card() is
  'MP-316 part 1: the signed-in Keep hire''s own home card. Read only. Answers {"show": false} unless system_settings.keep_card_enabled is true.';

-- The one writer in this slice: the caller saves the state they will be licensed in.
-- The application row keeps it when there is one and its state is blank; otherwise agents.metadata.keep_state.
-- apex.xcel_backfill is set for the transaction, so the licensing triggers on applications send nothing.
create or replace function public.keep_pick_state(p_state text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_state text := upper(trim(coalesce(p_state, '')));
  v_agent_id uuid;
  v_app_id uuid;
  v_saved text;
begin
  if v_uid is null then
    raise exception 'Sign in to save your state' using errcode = '42501';
  end if;
  if not galaxy_operations.keep_card_on() then
    raise exception 'The card is switched off' using errcode = '42501';
  end if;
  if v_state not in ('AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS',
                     'MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY') then
    raise exception 'Pick a state from the list' using errcode = '22023';
  end if;

  select a.id, a.source_application_id into v_agent_id, v_app_id
    from public.agents a
    join galaxy_operations.v_keep_hires k on k.agent_id = a.id
   where a.user_id = v_uid
   order by a.created_at
   limit 1;
  if v_agent_id is null then
    raise exception 'No card for this account' using errcode = '42501';
  end if;

  perform set_config('apex.xcel_backfill', 'on', true);
  if v_app_id is not null then
    update public.applications ap
       set state = v_state
     where ap.id = v_app_id
       and nullif(trim(ap.state), '') is null;
    if found then v_saved := 'application'; end if;
  end if;
  if v_saved is null then
    update public.agents a
       set metadata = coalesce(a.metadata, '{}'::jsonb) || jsonb_build_object('keep_state', v_state, 'keep_state_at', now())
     where a.id = v_agent_id;
    v_saved := 'agent';
  end if;
  return jsonb_build_object('ok', true, 'state', v_state, 'saved_on', v_saved);
end;
$function$;

revoke all on function public.keep_pick_state(text) from public, anon;
grant execute on function public.keep_pick_state(text) to authenticated;
comment on function public.keep_pick_state(text) is
  'MP-316 part 1: a Keep hire saves their own licensing state. Never overwrites a state already on the application.';
