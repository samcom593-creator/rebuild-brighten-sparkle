-- Two small corrections. Each statement replaces one function body in place, so
-- the signature, owner, grants, SECURITY DEFINER setting and search_path stay as
-- they are. No trigger, table, schedule or row is touched, and nothing is sent.
-- Safe to run twice. Preserve the Galaxy booking URL installed by
-- 20261203063400_galaxy_booking_links.sql (main PR #207), including when
-- this older pending migration is applied after that migration is recorded.

-- 1. Chargeback date (protect_active_book, 20261202221000).
-- The stamp set chargeback_at to now() on every change into chargeback, even when
-- the same write supplied the verified date of the chargeback. That restarted the
-- seven-day clock from the moment of entry and put the wrong date on the record.
create or replace function public.stamp_policy_repost_chargeback() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if 'charged_back' in (public.fn_commissions_loss_kind(new.status),public.fn_commissions_loss_kind(new.chargeback_status),
                       public.fn_commissions_loss_kind(new.policy_status_standard))
     and (tg_op='INSERT' or not coalesce('charged_back' in (public.fn_commissions_loss_kind(old.status),
          public.fn_commissions_loss_kind(old.chargeback_status),public.fn_commissions_loss_kind(old.policy_status_standard)),false))
     -- A date supplied with this write is the verified time of the chargeback:
     -- keep it. On an update, a date left on the row by an earlier chargeback is
     -- not a supplied one, so a later change back into chargeback still starts a
     -- new clock.
     and (new.chargeback_at is null
          or (tg_op='UPDATE' and new.chargeback_at is not distinct from old.chargeback_at))
  then new.chargeback_at := now(); end if;
  return new;
end $$;


-- 2. License alert name (recruit_license_handoff, 20261130110000).
-- The alert to the owner took the person's name from the application only. A team
-- member with no linked application was announced as "Galaxy hire". Who receives
-- the alert, when, and everything else in it are unchanged.
create or replace function public.fn_recruit_license_handoff(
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
