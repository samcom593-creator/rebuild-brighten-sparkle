alter table public.hire_lane_email_outbox
  drop constraint hire_lane_email_outbox_kind_check,
  add constraint hire_lane_email_outbox_kind_check check (kind in (
    'starter_pack', 'contracting_request', 'recruit_page', 'recruit_digest',
    'morning_leads', 'license_state_ask',
    'recruit_license_owner', 'recruit_license_call', 'recruit_license_contracting'
  ));

insert into public.recruit_touch_kinds (source, key_pattern, kind, note) values
  ('email_delivery_log', 'hire-lane-recruit_license_owner', 'staff', 'License milestone alert to Sam.'),
  ('email_delivery_log', 'hire-lane-recruit_license_call', 'operational', 'Licensed applicant call invitation.'),
  ('email_delivery_log', 'hire-lane-recruit_license_contracting', 'operational', 'Contracting links for a verified Galaxy hire.')
on conflict (source, key_pattern) do nothing;

create function public.fn_recruit_license_handoff(
  p_application_id uuid, p_agent_id uuid, p_offer_call boolean
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  app public.applications%rowtype;
  hire public.agents%rowtype;
  v_owner constant uuid := '71826bba-5577-4810-a226-1f6f2ad5288a';
  v_call constant text := 'https://calendly.com/apexfinancialempire/licensed-prospect-call-clone';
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
  v_name := coalesce(nullif(btrim(concat_ws(' ', app.first_name, app.last_name)), ''), 'Galaxy hire');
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
$$;

create function public.trg_recruit_license_handoff()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if tg_table_name = 'applications' then
    if tg_op = 'UPDATE' then
      if old.license_status is not distinct from new.license_status then return new; end if;
    end if;
    -- The new-application welcome already offers a call.
    perform public.fn_recruit_license_handoff(new.id, null, tg_op = 'UPDATE');
  else
    if tg_op = 'UPDATE' then
      if old.status is not distinct from new.status
        and old.license_status is not distinct from new.license_status
        and old.source_application_id is not distinct from new.source_application_id then return new; end if;
    end if;
    perform public.fn_recruit_license_handoff(null, new.id, true);
  end if;
  return new;
end;
$$;

revoke all on function public.fn_recruit_license_handoff(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.trg_recruit_license_handoff() from public, anon, authenticated;
grant execute on function public.fn_recruit_license_handoff(uuid, uuid, boolean) to service_role;

create trigger trg_recruit_license_application
  after insert or update of license_status on public.applications
  for each row execute function public.trg_recruit_license_handoff();

create trigger trg_recruit_license_hire
  after insert or update of status, license_status, source_application_id on public.agents
  for each row execute function public.trg_recruit_license_handoff();


create index recruit_license_verification_lookup on public.notification_log
  ((metadata->>'application_id'), created_at)
  where notification_type = 'recruit_license_verification' and status = 'verified';

create function public.fn_record_recruit_license_verification(
  p_application_id uuid, p_npn text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_checked_at timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role'
    and not coalesce(public.has_role(auth.uid(), 'admin'), false) then
    raise exception 'Admin license verification required' using errcode = '42501';
  end if;
  if p_npn is null or btrim(p_npn) !~ '^[0-9]{1,10}$' then
    raise exception 'Invalid NPN' using errcode = '22023';
  end if;

  update public.applications
  set nipr_verified = true, nipr_verified_at = v_checked_at
  where id = p_application_id and license_status = 'licensed' and btrim(nipr_number) = btrim(p_npn);
  if not found then
    raise exception 'The licensed application and NPN must match' using errcode = '22023';
  end if;

  insert into public.notification_log (
    channel, notification_type, status, title, message, metadata, created_at
  ) values (
    'system', 'recruit_license_verification', 'verified', 'Recruit license verified',
    'Active life insurance license checked against the official registry.',
    jsonb_build_object('application_id', p_application_id, 'npn', btrim(p_npn), 'source', 'registry',
                       'verified_by', auth.uid()), v_checked_at
  );
  perform public.fn_recruit_license_handoff(p_application_id, null, true);
end;
$$;

revoke all on function public.fn_record_recruit_license_verification(uuid, text) from public, anon;
grant execute on function public.fn_record_recruit_license_verification(uuid, text) to authenticated, service_role;
