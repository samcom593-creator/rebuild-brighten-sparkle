-- Owner-confirmed booked hire. Reuse the verified applicant login and let the
-- normal agents INSERT triggers enqueue training, onboarding and hire receipts.
do $$
declare
  interview public.interview_events;
  applicant public.applications;
  applicant_profile public.profiles;
  manager constant uuid := '7c3c5581-3544-437f-bfe2-91391afb217d';
  owner_user uuid;
  hire_id uuid;
  monday constant date := '2026-12-21';
begin
  select * into interview from public.interview_events
    where id = '62bedadc-abc0-4276-ae80-16b6ddbad6bb' for update;
  if not found or interview.outcome = 'hired' then return; end if;
  if interview.outcome is not null or interview.application_id is distinct from
      '47943681-9bf2-4427-babc-e9edb640e31b'::uuid then
    raise exception 'The booked interview changed';
  end if;
  select * into strict applicant from public.applications
    where id = interview.application_id for update;
  select * into strict applicant_profile from public.profiles
    where lower(email) = lower(applicant.email) for update;
  select user_id into strict owner_user from public.agents where id = manager;

  if lower(applicant.first_name || ' ' || applicant.last_name) is distinct from 'isaiah fleming'
      or applicant.license_status is distinct from 'licensed'
      or coalesce(applicant.nipr_number, '') !~ '^[0-9]{5,10}$'
      or lower(interview.invitee_email) is distinct from lower(applicant.email)
      or not exists (
        select 1 from auth.users where id = applicant_profile.user_id
          and lower(email) = lower(applicant.email)
          and email_confirmed_at is not null
          and coalesce(banned_until, '-infinity') < now()
      ) or exists (
        select 1 from public.agents where user_id = applicant_profile.user_id
          or profile_id = applicant_profile.id or source_application_id = applicant.id
          or nipr_number = applicant.nipr_number
      ) then
    raise exception 'Existing applicant identity requires review';
  end if;

  perform set_config('request.jwt.claim.sub', owner_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  update public.profiles set full_name = 'Isaiah Fleming', phone = coalesce(phone, applicant.phone)
    where id = applicant_profile.id;
  insert into public.agents (
    user_id, profile_id, display_name, manager_id, invited_by_manager_id, source_application_id,
    status, license_status, license_progress, onboarding_stage, has_training_course,
    start_date, origin, recruiter_agent_id, nipr_number, license_states, metadata
  ) values (
    applicant_profile.user_id, applicant_profile.id, 'Isaiah Fleming', manager, manager, applicant.id,
    'active', 'licensed', 'licensed', 'training_online', true,
    monday, 'application', manager, applicant.nipr_number, applicant.licensed_states,
    jsonb_build_object('origin', 'application', 'created_by_path', 'booked_interview_hire')
  ) returning id into hire_id;
  update public.applications set status = 'onboarding', closed_at = now(), assigned_agent_id = manager
    where id = applicant.id;
  perform public.set_expected_start(hire_id, monday, 'confirmed', 'Confirmed at booked interview.');
  perform public.cc_record_interview_disposition(
    interview.id, 'hired', 'Hired and starting Monday, December 21, 2026.', null,
    (select updated_at from public.interview_events where id = interview.id)
  );
end;
$$;
