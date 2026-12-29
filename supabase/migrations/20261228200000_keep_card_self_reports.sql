-- MP-316 The Keep, part 1: "No call asks" and the self-report taps, in one migration so a tap can never
-- run before the call asks are off.
--
-- A. No call asks. For a Keep hire, while system_settings.keep_card_enabled is 'true':
--      * fn_recruit_license_handoff skips its two "time with Sam" emails. The notice to the owner still goes.
--      * fn_license_milestone_emit skips its 'waiting_on_license' and 'licensed' texts, whoever moves the stage.
--    With the switch off both behave exactly as before. Each body below is the live one plus the marked lines.
--    Not behind the switch: set_agent_license_progress refuses a person marking their own row 'licensed'.
-- B. public.keep_self_report(kind, date, npn): the hire's own taps. It never sets 'licensed' and never
--    touches license_status.
--
-- Nothing here sends anything. It only stops messages.

-- ---------------------------------------------------------------- A. No call asks

-- True when the card is on and this application or agent row belongs to a Keep hire. 47 of 79 Keep hires have
-- no agents.source_application_id, and staff stage moves reach applications by profile email, so email counts too.
create or replace function galaxy_operations.keep_no_call_ask(p_application_id uuid, p_agent_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_email text;
begin
  if not galaxy_operations.keep_card_on() then return false; end if;
  select nullif(lower(btrim(ap.email)), '') into v_email from public.applications ap where ap.id = p_application_id;
  return exists (
    select 1
      from galaxy_operations.v_keep_hires k
      join public.agents a on a.id = k.agent_id
     where a.id = p_agent_id
        or a.source_application_id = p_application_id
        or (v_email is not null and exists (
              select 1 from public.profiles p
               where (p.id = a.profile_id or p.user_id = a.user_id)
                 and lower(btrim(p.email)) = v_email)));
end;
$$;
revoke all on function galaxy_operations.keep_no_call_ask(uuid, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_recruit_license_handoff(p_application_id uuid, p_agent_id uuid, p_offer_call boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  app public.applications%rowtype;
  hire public.agents%rowtype;
  v_owner constant uuid := '71826bba-5577-4810-a226-1f6f2ad5288a';
  v_call constant text := 'https://galaxyfinancial.org/booking/licensed-call';
  v_hub constant text := 'https://mgnagenthub.com/dashboard';
  v_profile constant text := 'https://galaxyfinancial.org/dashboard/contracting-profile';
  v_pipeline constant text := 'https://galaxyfinancial.org/dashboard/recruiting/licensed';
  v_verified boolean;
  v_booked boolean;
  v_name text;
  v_first text;
  v_phone text;
  v_state text;
  v_key text;
  v_subject text;
  v_plain text;
  v_html text;
  v_meta jsonb;
begin
  if p_agent_id is not null then
    select * into hire from public.agents
    where id = p_agent_id and status = 'active'
      and (canonical_agent_id is null or canonical_agent_id = id);
    if not found then return; end if;
  end if;

  select * into app from public.applications
  where id = coalesce(p_application_id, hire.source_application_id);
  if app.id is not null then
    if app.do_not_contact_at is not null
      or app.status in ('rejected', 'disqualified', 'lapsed', 'producing')
      or app.contracted_at is not null then
      return;
    end if;
    if hire.id is null then
      select * into hire from public.agents
      where source_application_id = app.id and status = 'active'
        and (canonical_agent_id is null or canonical_agent_id = id)
      order by id limit 1;
    end if;
  end if;

  if (app.license_status = 'licensed') is not true
    and (hire.license_status = 'licensed') is not true then return; end if;
  if hire.contracted_at is not null or hire.onboarding_completed_at is not null then return; end if;

  -- The flags on applications and agents can be changed by ordinary table writers.
  -- The restricted verification record confirms a lookup for this application and NPN.
  select exists (
    select 1 from public.notification_log n
    where n.notification_type = 'recruit_license_verification' and n.status = 'verified'
      and n.metadata->>'application_id' = app.id::text
      and n.metadata->>'npn' = btrim(app.nipr_number)
      and n.created_at = app.nipr_verified_at
  ) and (app.license_status = 'licensed' and app.nipr_verified) is true into v_verified;
  v_state := case when v_verified then 'verified' else 'reported' end;
  v_key := 'recruit_license:' || coalesce(app.id, hire.id)::text;
  v_meta := jsonb_build_object('application_id', app.id, 'agent_id', hire.id, 'license_state', v_state);
  v_first := coalesce(nullif(btrim(app.first_name), ''), 'there');
  -- A team member with no application still has a name on file. Use the name on
  -- their profile, then the name on their agent row, before the generic label.
  v_name := coalesce(
    nullif(btrim(concat_ws(' ', app.first_name, app.last_name)), ''),
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = hire.profile_id),
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.user_id = hire.user_id),
    nullif(btrim(hire.display_name), ''),
    'Galaxy hire');
  v_phone := regexp_replace(coalesce(app.phone, ''), '[^0-9]', '', 'g');
  if length(v_phone) = 10 then v_phone := '1' || v_phone; end if;
  if v_phone !~ '^1[0-9]{10}$' then v_phone := null; end if;

  select exists (
    select 1 from public.interview_events e
    where e.canceled_at is null and e.scheduled_at > now()
      and coalesce(e.invitee_status, '') not in ('canceled', 'cancelled')
      and not coalesce(e.is_backfill_duplicate, false)
      and (e.application_id = app.id or e.agent_id = hire.id
           or (nullif(btrim(app.email), '') is not null and lower(btrim(e.invitee_email)) = lower(btrim(app.email))))
      and (e.call_track in ('licensed', 'onboarding') or e.event_type_name ~* '(^|[^a-z])(licensed|onboarding)([^a-z]|$)')
  ) into v_booked;

  v_subject := 'License ' || v_state || ': ' || regexp_replace(v_name, '[\r\n]+', ' ', 'g');
  v_plain := v_name || case when v_verified then ' has a verified license.'
    else ' reported a license. Verify it in Galaxy before contracting.' end
    || case when v_booked then E'\nCall already booked.' else '' end
    || coalesce(E'\nCall: +' || v_phone, '') || E'\n' || v_pipeline;
  v_html := '<p>' || public.fn_pkg2_html_escape(v_name)
    || case when v_verified then ' has a verified license.'
      else ' reported a license. Verify it in Galaxy before contracting.' end
    || case when v_booked then ' Call already booked.' else '' end || '</p>'
    || coalesce('<p><a href="tel:+' || v_phone || '">Call now</a></p>', '')
    || '<p><a href="' || v_pipeline || '">Open hiring pipeline</a></p>';

  perform public.fn_hire_lane_email_enqueue(
    'recruit_license_owner', v_key || ':owner:' || v_state, v_owner, null,
    v_subject, v_plain, v_html, p_meta => v_meta
  );

  -- MP-316: a Keep hire's home card carries the next step, so no "time with Sam" email goes to them.
  if galaxy_operations.keep_no_call_ask(app.id, hire.id) then return; end if;

  if app.id is not null and (app.email_consent_given is not true
    or app.email_bounced_at is not null or app.email_bad_at is not null) then return; end if;

  if v_verified and hire.user_id is not null and hire.email_bounced_at is null
    and exists (
      select 1 from auth.users u
      where u.id = hire.user_id and lower(btrim(u.email)) = lower(btrim(app.email))
    ) then
    v_subject := 'Start your Galaxy contracting';
    v_plain := 'Hey ' || v_first || ', your license is verified. Start carrier contracting: ' || v_hub
      || E'\nComplete your Galaxy profile: ' || v_profile;
    v_html := '<p>Hey ' || public.fn_pkg2_html_escape(v_first)
      || ', your license is verified.</p><p><a href="' || v_hub || '">Start carrier contracting</a><br>'
      || '<a href="' || v_profile || '">Complete your Galaxy profile</a></p>';
    if not v_booked and not exists (
      select 1 from public.hire_lane_email_outbox
      where dedupe_key = v_key || ':call' and status in ('queued', 'requested', 'sent')
    ) then
      v_plain := v_plain || E'\nPick a time with Sam: ' || v_call;
      v_html := v_html || '<p><a href="' || v_call || '">Pick a time with Sam</a></p>';
    end if;
    perform public.fn_hire_lane_email_enqueue(
      'recruit_license_contracting', v_key || ':contracting', hire.user_id, hire.id,
      v_subject, v_plain, v_html, p_to_email => app.email, p_meta => v_meta
    );
  elsif p_offer_call and not v_booked and app.id is not null
    and nullif(btrim(app.email), '') is not null then
    perform public.fn_hire_lane_email_enqueue(
      'recruit_license_call', v_key || ':call', hire.user_id, hire.id,
      'Pick a time with Sam',
      'Hey ' || v_first || ', ready to talk about getting started? Grab 15 minutes with Sam: ' || v_call,
      '<p>Hey ' || public.fn_pkg2_html_escape(v_first)
        || ', ready to talk about getting started? <a href="' || v_call || '">Grab 15 minutes with Sam</a>.</p>',
      p_to_email => app.email, p_meta => v_meta
    );
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_license_milestone_emit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_template public.license_milestone_templates%ROWTYPE;
  v_phone    text;
  v_body     text;
BEGIN
  -- WP1 (20261111100000): historic Xcel write-back runs with apex.xcel_backfill=on.
  -- A milestone that happened before the forward-only cutoff is history, not news:
  -- no recruit SMS, no Sam SMS/email, no team post, no inbox item.
  IF current_setting('apex.xcel_backfill', true) = 'on' THEN RETURN NEW; END IF;
  IF NEW.license_progress IS NULL OR NEW.license_progress = OLD.license_progress THEN
    RETURN NEW;
  END IF;
  -- MP-316: both of these templates ask for a call with Sam. A Keep hire gets neither, whoever moves the stage.
  IF NEW.license_progress::text IN ('waiting_on_license', 'licensed')
     AND galaxy_operations.keep_no_call_ask(NEW.id, NULL) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_template
    FROM public.license_milestone_templates
   WHERE template_key = NEW.license_progress::text AND is_active = true
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  v_phone := regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g');
  IF length(v_phone) < 10 THEN
    INSERT INTO public.license_milestone_outbox
      (application_id, prev_progress, new_progress, to_phone, template_key, rendered_body, status, last_error)
    VALUES
      (NEW.id, OLD.license_progress::text, NEW.license_progress::text, NEW.phone, NEW.license_progress::text, '', 'skipped', 'phone_too_short');
    RETURN NEW;
  END IF;
  v_body := replace(v_template.body, '{first_name}', COALESCE(NEW.first_name, 'there'));
  INSERT INTO public.license_milestone_outbox
    (application_id, prev_progress, new_progress, to_phone, template_key, rendered_body)
  VALUES
    (NEW.id, OLD.license_progress::text, NEW.license_progress::text, NEW.phone, NEW.license_progress::text, v_body);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_agent_license_progress(p_agent_id uuid, p_progress text, p_test_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor_agent_id uuid;
  v_target public.agents%rowtype;
  v_is_staff boolean;
  v_email text;
  v_now timestamptz := now();
begin
  if p_progress not in (
    'unlicensed', 'course_purchased', 'finished_course', 'test_scheduled',
    'failed_test', 'passed_test', 'fingerprints_done', 'waiting_on_license', 'licensed'
  ) then
    raise exception 'invalid_license_progress';
  end if;

  select * into v_target from public.agents where id = p_agent_id;
  if v_target.id is null then raise exception 'agent_not_found'; end if;

  select a.id into v_actor_agent_id
  from public.agents a
  where a.user_id = auth.uid()
  order by a.created_at
  limit 1;

  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role::text in ('admin', 'super_admin', 'owner', 'va_manager', 'va')
  ) into v_is_staff;

  if auth.role() <> 'service_role'
     and auth.uid() <> v_target.user_id
     and not v_is_staff
     and coalesce(v_target.manager_id, v_target.invited_by_manager_id) <> v_actor_agent_id then
    raise exception 'forbidden';
  end if;

  -- MP-316: nobody marks their own row licensed. Staff check the license first.
  if p_progress = 'licensed'
     and auth.role() is distinct from 'service_role'
     and auth.uid() = v_target.user_id
     and not v_is_staff then
    raise exception 'staff only';
  end if;

  if p_progress = 'licensed'
     and length(regexp_replace(coalesce(v_target.nipr_number, ''), '[^0-9]', '', 'g')) not between 5 and 10 then
    raise exception 'npn_required_before_licensed';
  end if;

  update public.agents
  set license_progress = p_progress::public.license_progress,
      license_status = (case when p_progress = 'licensed' then 'licensed'
                             when license_status = 'licensed' then 'pending'
                             else license_status::text end)::public.license_status,
      licensed_at = case when p_progress = 'licensed' then coalesce(licensed_at, v_now)
                         when license_status = 'licensed' then null
                         else licensed_at end,
      updated_at = v_now
  where id = p_agent_id;

  select lower(btrim(p.email)) into v_email
  from public.profiles p
  where p.id = v_target.profile_id
  limit 1;

  if v_email is not null then
    update public.applications
    set license_progress = p_progress::public.license_progress,
        license_status = (case when p_progress = 'licensed' then 'licensed'
                               when license_status = 'licensed' then 'pending'
                               else license_status::text end)::public.license_status,
        test_scheduled_date = case when p_progress = 'test_scheduled' then p_test_date
                                   else test_scheduled_date end,
        exam_scheduled_at = case when p_progress = 'test_scheduled' and p_test_date is not null
                                 then p_test_date::timestamptz else exam_scheduled_at end,
        exam_passed_at = case when p_progress in ('passed_test', 'fingerprints_done', 'waiting_on_license', 'licensed')
                              then coalesce(exam_passed_at, v_now) else exam_passed_at end,
        fingerprints_submitted_at = case when p_progress in ('fingerprints_done', 'waiting_on_license', 'licensed')
                                         then coalesce(fingerprints_submitted_at, v_now) else fingerprints_submitted_at end,
        licensed_at = case when p_progress = 'licensed' then coalesce(licensed_at, v_now)
                           when license_status = 'licensed' then null else licensed_at end,
        updated_at = v_now
    where lower(btrim(email)) = v_email
      and terminated_at is null;
  end if;

  return jsonb_build_object('ok', true, 'agent_id', p_agent_id, 'progress', p_progress);
end;
$function$;

-- ---------------------------------------------------------------- B. Self-reports

-- "I applied" in AZ, CA, GA and PA lands on 'waiting_fingerprints'. This trigger rewrites that stage to
-- 'fingerprints_done' on every write, which would tell the hire their fingerprints are done before they are.
-- Live body plus one condition: the card's own write keeps the stage, and a later write that leaves the stage
-- alone keeps it too. Every other writer is normalized as before.
CREATE OR REPLACE FUNCTION public.fn_normalize_license_progress()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN IF NEW.license_progress::text = 'exam_passed' THEN NEW.license_progress := 'passed_test'::license_progress; END IF; IF NEW.license_progress::text = 'waiting_fingerprints' AND coalesce(current_setting('apex.keep_self_report', true), '') <> 'on' AND NOT (TG_OP = 'UPDATE' AND OLD.license_progress IS NOT DISTINCT FROM NEW.license_progress) THEN NEW.license_progress := 'fingerprints_done'::license_progress; END IF; RETURN NEW; END; $function$;

alter table public.licensing_self_reports drop constraint if exists licensing_self_reports_kind_check;
alter table public.licensing_self_reports add constraint licensing_self_reports_kind_check
  check (kind = any (array['exam_scheduled', 'exam_passed', 'npn',
                           'course_started', 'course_finished', 'applied', 'fingerprinted', 'exam_failed']));

-- One tap on the card, by the signed-in Keep hire, about their own licensing.
--
-- The stage is written here directly and not through set_agent_license_progress. Under apex.xcel_backfill that
-- function sends nothing either, but it also writes license_status (it turns 'licensed' back to 'pending' and
-- fires every license_status trigger on agents), finds applications by email instead of the hire's own
-- application, stamps exam and fingerprint dates the hire did not report, and refuses 'waiting_fingerprints'.
--
-- With an application: the stage and dates go on it, agents.license_progress follows, and a dated
-- licensing_self_reports row is filed. Without one: the stage goes on agents and the dates in agents.metadata
-- (keep_reports, keep_exam_date), because a report row needs an application.
-- A stage never moves back, except that "I did not pass" returns the hire to booking.
create or replace function public.keep_self_report(p_kind text, p_date date default null, p_npn text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_agent public.agents%rowtype;
  v_app public.applications%rowtype;
  v_has_app boolean := false;
  v_state text;
  v_app_first boolean;
  v_fp_needed boolean;
  v_fp_done boolean;
  v_npn text;
  v_cur public.license_progress;
  v_target public.license_progress;
  v_move boolean := false;
  v_reports jsonb;
  v_meta jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in to save this' using errcode = '42501';
  end if;
  if not galaxy_operations.keep_card_on() then
    raise exception 'The card is switched off' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('course_started', 'course_finished', 'exam_scheduled', 'exam_passed', 'exam_failed',
                                      'applied', 'fingerprinted', 'npn') then
    raise exception 'Unknown update' using errcode = '22023';
  end if;

  -- The caller's own row, picked the same way keep_card() picks it. Locked, so a double tap runs one after the other.
  select a.* into v_agent
    from public.agents a
   where a.id = (select a2.id from public.agents a2
                   join galaxy_operations.v_keep_hires k on k.agent_id = a2.id
                  where a2.user_id = v_uid
                  order by a2.created_at
                  limit 1)
     for update;
  if not found then
    raise exception 'No card for this account' using errcode = '42501';
  end if;
  if v_agent.license_status::text = 'licensed' then
    raise exception 'Your license is already on file' using errcode = '22023';
  end if;
  select ap.* into v_app from public.applications ap where ap.id = v_agent.source_application_id for update;
  v_has_app := found;

  -- No licensing milestone or message follows any write below.
  perform set_config('apex.xcel_backfill', 'on', true);

  v_reports := coalesce(v_agent.metadata->'keep_reports', '{}'::jsonb);

  -- The NPN is a claim for staff to check. It never moves the stage or license_status.
  if p_kind = 'npn' then
    v_npn := regexp_replace(coalesce(p_npn, ''), '[^0-9]', '', 'g');
    if v_npn !~ '^[0-9]{5,10}$' then
      raise exception 'An NPN is 5 to 10 digits' using errcode = '22023';
    end if;
    if v_has_app then
      if not exists (select 1 from public.licensing_self_reports r
                      where r.application_id = v_app.id and r.kind = 'npn' and r.npn = v_npn
                        and r.created_at > now() - interval '2 minutes') then
        insert into public.licensing_self_reports(application_id, kind, npn) values (v_app.id, 'npn', v_npn);
      end if;
    else
      begin
        perform public.update_my_agent_profile(jsonb_build_object('nipr_number', v_npn));
      exception when unique_violation then
        raise exception 'That NPN is already on file for another agent' using errcode = '23505';
      end;
      update public.agents a
         set metadata = coalesce(a.metadata, '{}'::jsonb)
                        || jsonb_build_object('keep_reports', v_reports || jsonb_build_object('npn', now()))
       where a.id = v_agent.id;
    end if;
    return jsonb_build_object('ok', true, 'kind', p_kind, 'moved', false,
                              'saved_on', case when v_has_app then 'application' else 'agent' end);
  end if;

  -- An application already marked licensed is with staff. Writing a stage on it would make the licensing triggers
  -- finish the job and set 'licensed', which no tap may do.
  if v_agent.license_progress in ('licensed', 'in_field_training')
     or (v_has_app and (v_app.license_status::text = 'licensed' or v_app.licensed_at is not null
                        or coalesce(v_app.license_progress in ('licensed', 'in_field_training'), false))) then
    raise exception 'Your license is already on file' using errcode = '22023';
  end if;

  v_cur := case when v_has_app then coalesce(v_app.license_progress, 'unlicensed') else coalesce(v_agent.license_progress, 'unlicensed') end;

  if p_kind = 'exam_scheduled' and (p_date is null or p_date < v_today or p_date > v_today + 365) then
    raise exception 'Pick the date of your exam' using errcode = '22023';
  end if;

  if p_kind in ('applied', 'fingerprinted') then
    -- The same state rule as keep_card().
    v_state := coalesce(case when upper(trim(v_app.state)) ~ '^[A-Z]{2}$' then upper(trim(v_app.state)) end,
                        case when upper(v_agent.metadata->>'keep_state') ~ '^[A-Z]{2}$' then upper(v_agent.metadata->>'keep_state') end);
    if v_state is null then
      raise exception 'Pick your state first' using errcode = '22023';
    end if;
    v_app_first := v_state in ('AZ', 'CA', 'GA', 'PA');
    select r.fingerprint_required into v_fp_needed
      from public.licensing_state_requirements r where r.state = v_state and r.is_active;
    if p_kind = 'fingerprinted' and v_fp_needed is false then
      -- keep_card() reads any fingerprint stage in these states as "applied", so saving one would skip a step.
      raise exception 'Your state does not ask for fingerprints' using errcode = '22023';
    end if;
    v_fp_done := case when v_has_app then coalesce(v_app.fingerprint_done, false) or v_app.fingerprints_submitted_at is not null
                      else v_reports ? 'fingerprinted' end;
  end if;

  v_target := case p_kind
    when 'course_started' then 'course_purchased'
    when 'course_finished' then 'finished_course'
    when 'exam_scheduled' then 'test_scheduled'
    when 'exam_failed' then 'failed_test'
    when 'exam_passed' then 'passed_test'
    -- Application first: fingerprints are still ahead, unless they are already in.
    when 'applied' then case when v_app_first and not v_fp_done then 'waiting_fingerprints' else 'waiting_on_license' end
    when 'fingerprinted' then case when v_app_first then 'waiting_on_license' else 'fingerprints_done' end
  end::public.license_progress;

  v_move := case when p_kind = 'exam_failed' then public.fn_license_stage_rank(v_cur) <= public.fn_license_stage_rank('passed_test')
                 else public.fn_license_stage_rank(v_cur) <= public.fn_license_stage_rank(v_target) end;
  if not v_move and p_kind in ('exam_scheduled', 'exam_failed') then
    return jsonb_build_object('ok', true, 'kind', p_kind, 'moved', false, 'progress', v_cur);
  end if;

  if v_has_app then
    if v_move then
      perform set_config('apex.keep_self_report', 'on', true);
      update public.applications ap set license_progress = v_target where ap.id = v_app.id;
      perform set_config('apex.keep_self_report', 'off', true);
    end if;
    update public.applications ap
       set course_started_at = case when p_kind = 'course_started' then coalesce(ap.course_started_at, now()) else ap.course_started_at end,
           test_scheduled_date = case p_kind when 'exam_scheduled' then p_date when 'exam_failed' then null else ap.test_scheduled_date end,
           exam_scheduled_at = case when p_kind = 'exam_scheduled' then p_date::timestamptz else ap.exam_scheduled_at end,
           -- A pass on file would keep the exam step ticked, so "I did not pass" clears it.
           exam_passed_at = case p_kind when 'exam_passed' then coalesce(ap.exam_passed_at, now()) when 'exam_failed' then null else ap.exam_passed_at end,
           fingerprints_submitted_at = case when p_kind = 'fingerprinted' then coalesce(ap.fingerprints_submitted_at, now()) else ap.fingerprints_submitted_at end,
           fingerprint_done = case when p_kind = 'fingerprinted' then true else ap.fingerprint_done end
     where ap.id = v_app.id;
    -- Filed after the stage, so the report trigger finds nothing left to stamp. A double tap files one row.
    if (v_move and v_cur is distinct from v_target)
       or not exists (select 1 from public.licensing_self_reports r
                       where r.application_id = v_app.id and r.kind = p_kind
                         and r.exam_date is not distinct from (case when p_kind = 'exam_scheduled' then p_date end)) then
      insert into public.licensing_self_reports(application_id, kind, exam_date)
      values (v_app.id, p_kind, case when p_kind = 'exam_scheduled' then p_date end);
    end if;
  end if;

  v_meta := coalesce(v_agent.metadata, '{}'::jsonb);
  if not v_has_app then
    -- The first date stands, except for an exam, where the newest one counts.
    if p_kind in ('exam_scheduled', 'exam_passed', 'exam_failed') or not v_reports ? p_kind then
      v_reports := v_reports || jsonb_build_object(p_kind, now());
    end if;
    v_meta := v_meta || jsonb_build_object('keep_reports', v_reports);
    if p_kind = 'exam_scheduled' then v_meta := v_meta || jsonb_build_object('keep_exam_date', p_date); end if;
    if p_kind = 'exam_failed' then v_meta := v_meta - 'keep_exam_date'; end if;
  end if;
  update public.agents a
     set license_progress = case when v_move and (p_kind = 'exam_failed'
                                                  or public.fn_license_stage_rank(a.license_progress) <= public.fn_license_stage_rank(v_target))
                                 then v_target else a.license_progress end,
         metadata = v_meta
   where a.id = v_agent.id;

  return jsonb_build_object('ok', true, 'kind', p_kind, 'moved', v_move and v_cur is distinct from v_target,
                            'progress', case when v_move then v_target else v_cur end,
                            'saved_on', case when v_has_app then 'application' else 'agent' end);
end;
$function$;

revoke all on function public.keep_self_report(text, date, text) from public, anon;
grant execute on function public.keep_self_report(text, date, text) to authenticated;
comment on function public.keep_self_report(text, date, text) is
  'MP-316 part 1: a Keep hire reports their own licensing step from the home card. Sends nothing, never sets licensed, never touches license_status.';
