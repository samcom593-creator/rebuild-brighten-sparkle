-- Sam 2026-12-09: "Remove the calendar email from people's to onboard with me because that's
-- too much workload for me. Instead, make an automated AI video." The onboarding call is gone:
-- the first onboarding email now carries the video, the booking reminders stop, and the
-- roadmap's contracting step no longer waits on a call.

CREATE OR REPLACE FUNCTION public.fn_sweep_onboarding_call_gaps()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_n int := 0;
  r record;
begin
  -- Safety net for "once hired -> onboarding email sent" (since 2026-12-09 that email is the
  -- onboarding video, not a call booking; the queue kind keeps its old name): the
  -- on-hire trigger can miss agents inserted while agents triggers are
  -- suspended (bulk status corrections). Sweep RECENT (30d) licensed+active
  -- hires that have no onboarding call booked or queued and enqueue one.
  -- Idempotent (fn_enqueue_onboarding_call_booking guards on existing call);
  -- scoped to recent hires so established veterans never get a belated invite.
  for r in
    select a.id from public.agents a
    where a.license_status = 'licensed' and a.status = 'active'
      and coalesce(a.is_deactivated,false)=false and coalesce(a.is_inactive,false)=false
      and not public.fn_agent_is_roster_excluded(a.id)
      and a.created_at > now() - interval '30 days'
      and public.fn_agent_onboarding_call_booking(a.id) is null
      and not exists (select 1 from public.agent_onboarding_queue q where q.agent_id=a.id and q.email_kind='onboarding_call')
  loop
    if (public.fn_enqueue_onboarding_call_booking(r.id,'sweep')->>'enqueued')::boolean then v_n := v_n + 1; end if;
  end loop;

  -- 2026-12-09: the d2/d5/d10 booking reminders are retired. The first email is now the
  -- onboarding video, and there is no call to chase.
  return v_n;
end $function$;

CREATE OR REPLACE FUNCTION public.apex_agent_onboarding_roadmap(p_agent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_agent public.agents%rowtype;
  v_name text;
  v_licensed boolean;
  v_slack_verified boolean;
  v_slack boolean;
  v_call boolean;
  v_intake boolean;
  v_contracting boolean;
  v_active_modules integer;
  v_started_modules integer;
  v_passed_modules integer;
  v_training boolean;
  v_dialer boolean;
  v_first_deal boolean;
  v_slack_url text;
  v_call_url text;
  v_steps jsonb := '[]'::jsonb;
  v_done integer := 0;
  v_total integer;
  v_next jsonb;
begin
  if auth.uid() is null or not public.apex_can_read_agent(p_agent_id) then
    raise exception 'Not permitted to view this onboarding roadmap' using errcode = '42501';
  end if;

  select * into v_agent from public.agents where id = p_agent_id;
  if not found then raise exception 'Agent not found' using errcode = 'P0002'; end if;

  select coalesce(nullif(trim(v_agent.display_name), ''), nullif(trim(p.full_name), ''), 'Galaxy agent')
    into v_name
    from public.profiles p
   where p.id = v_agent.profile_id or p.user_id = v_agent.user_id
   order by (p.id = v_agent.profile_id) desc
   limit 1;
  v_name := coalesce(v_name, nullif(trim(v_agent.display_name), ''), 'Galaxy agent');

  v_licensed := v_agent.license_status::text = 'licensed';
  select exists (
    select 1 from public.messaging_identity_links mil
     where mil.agent_id = p_agent_id
       and mil.verification_status = 'verified'
       and mil.revoked_at is null
  ) into v_slack_verified;
  v_slack := v_slack_verified or v_agent.slack_joined_at is not null;
  v_call := public.fn_agent_onboarding_call_booking(p_agent_id) is not null;
  select exists (
    select 1 from public.contracting_intakes ci
     where ci.status in ('accepted', 'completed')
       and (
         ci.agent_id = p_agent_id
         or (v_agent.nipr_number is not null and ci.npn = v_agent.nipr_number)
       )
  ) into v_intake;
  -- 2026-12-09: no onboarding call. The onboarding video replaced it, so contracting is
  -- complete on the intake alone.
  v_contracting := v_intake or v_agent.contracted_at is not null;

  select count(*)::int into v_active_modules from public.onboarding_modules where is_active = true;
  select count(*)::int,
         count(*) filter (where p.passed = true or p.completed_at is not null)::int
    into v_started_modules, v_passed_modules
    from public.onboarding_progress p
    join public.onboarding_modules m on m.id = p.module_id and m.is_active = true
   where p.agent_id = p_agent_id;
  v_training := v_agent.onboarding_completed_at is not null
    or (v_active_modules > 0 and v_passed_modules >= v_active_modules);
  v_dialer := coalesce(v_agent.has_dialer_login, false);
  v_first_deal := v_agent.first_deal_at is not null or exists (
    select 1 from public.deals d where d.agent_id = p_agent_id limit 1
  );

  select value into v_slack_url from public.system_settings where key = 'slack_community_invite_url';
  select value into v_call_url from public.system_settings where key = 'onboarding_call_scheduling_url';
  v_slack_url := coalesce(nullif(trim(v_slack_url), ''), 'https://apex-financial.org/dashboard/community');
  v_call_url := coalesce(nullif(trim(v_call_url), ''), 'https://galaxyfinancial.org/booking/onboarding-call');

  v_steps := v_steps || jsonb_build_array(jsonb_build_object(
    'key', 'slack', 'label', 'Join the Galaxy Slack',
    'detail', case
      when v_slack_verified then 'Workspace identity verified. Team support and daily updates are live.'
      when v_slack then 'You marked Slack as joined. Team support and daily updates are in #general.'
      else 'Join the team workspace; your invite was also sent by email. Tap "I''ve joined Slack" once you are in.' end,
    'status', case when v_slack then 'complete' else 'available' end,
    'action_label', case when v_slack then null else 'Join Slack' end,
    'action_url', case when v_slack then null else v_slack_url end
  ));
  if v_slack then v_done := v_done + 1; end if;

  if not v_licensed then
    v_steps := v_steps || jsonb_build_array(jsonb_build_object(
      'key', 'license', 'label', 'Finish your licensing roadmap',
      'detail', 'Update course, exam, fingerprint, and license milestones as they happen.',
      'status', 'current',
      'action_label', 'Open licensing roadmap',
      'action_url', '/get-licensed'
    ));
  end if;

  v_steps := v_steps || jsonb_build_array(jsonb_build_object(
    'key', 'contracting',
    'label', 'Finish contracting',
    'detail', case
      when v_contracting then 'Contracting intake received.'
      else 'Watch your onboarding video at galaxyfinancial.org/welcome, then submit your contracting intake to finish this milestone.' end,
    'status', case when v_contracting then 'complete' when v_licensed then 'current' else 'locked' end,
    'action_label', case when v_contracting then null else 'Complete contracting' end,
    'action_url', case when v_contracting or not v_licensed then null else '/start-contracting' end
  ));
  if v_contracting then v_done := v_done + 1; end if;

  v_steps := v_steps || jsonb_build_array(jsonb_build_object(
    'key', 'training', 'label', 'Complete online onboarding',
    'detail', case when v_training then 'All required onboarding modules are complete.' when v_started_modules > 0 then v_passed_modules || ' of ' || v_active_modules || ' required modules complete.' else 'Watch the Galaxy, script, objections, ReadyMode, pipeline, deal-posting, and underwriting walkthroughs.' end,
    'status', case when v_training then 'complete' when v_contracting then 'current' else 'locked' end,
    'action_label', case when v_training then null else 'Open training' end,
    'action_url', case when v_contracting and not v_training then '/dashboard/recruiting/training/library' else null end
  ));
  if v_training then v_done := v_done + 1; end if;

  v_steps := v_steps || jsonb_build_array(jsonb_build_object(
    'key', 'dialer', 'label', 'Get ReadyMode field-ready',
    'detail', case when v_dialer then 'ReadyMode access is confirmed.' else 'Finish the four system walkthroughs and have your manager confirm dialer access.' end,
    'status', case when v_dialer then 'complete' when v_training then 'current' else 'locked' end,
    'action_label', case when v_dialer then null else 'Review ReadyMode training' end,
    'action_url', case when v_training and not v_dialer then '/dashboard/recruiting/training/library' else null end
  ));
  if v_dialer then v_done := v_done + 1; end if;

  v_steps := v_steps || jsonb_build_array(jsonb_build_object(
    'key', 'first_deal', 'label', 'Post your first deal',
    'detail', case when v_first_deal then 'First sale is recorded in the canonical production ledger.' else 'Launch into the field and post the sale immediately so production and commissions update live.' end,
    'status', case when v_first_deal then 'complete' when v_dialer then 'current' else 'locked' end,
    'action_label', case when v_first_deal then null else 'Post a deal' end,
    'action_url', case when v_dialer and not v_first_deal then '/dashboard/production' else null end
  ));
  if v_first_deal then v_done := v_done + 1; end if;

  v_total := jsonb_array_length(v_steps);
  select step into v_next
    from jsonb_array_elements(v_steps) step
   where step->>'status' = 'current'
   limit 1;

  return jsonb_build_object(
    'agent_id', p_agent_id,
    'agent_name', v_name,
    'path', case when v_licensed then 'licensed' else 'unlicensed' end,
    'completed_steps', v_done,
    'total_steps', v_total,
    'progress_percent', case when v_total = 0 then 0 else round(100.0 * v_done / v_total)::int end,
    'next_step_key', v_next->>'key',
    'next_step_label', v_next->>'label',
    'next_step_detail', v_next->>'detail',
    'next_step_url', v_next->>'action_url',
    'next_step_action', v_next->>'action_label',
    'slack_join_source', case when v_slack_verified then 'verified_link' when v_slack then 'self_reported' else null end,
    'contact_name', 'Milver Taca',
    'contact_email', 'milver.taca@gmail.com',
    'steps', v_steps
  );
end;
$function$;

-- Close any booking reminder that is still waiting (parked imports stay parked at infinity).
update public.agent_onboarding_queue
   set attempt_count = 5, last_error = 'retired: onboarding call reminders stopped 2026-12-09'
 where email_kind in ('onboarding_call_reminder_d2', 'onboarding_call_reminder_d5', 'onboarding_call_reminder_d10')
   and sent_at is null and attempt_count < 5 and target_send_at < 'infinity';
