-- Pipeline editing uses the role and row scope shared by the UI and RPC.
-- VA-only access stays read-only. Manual agent contact is a recorded touch.
create or replace function public.rp_pipeline_can_edit(p_application_id uuid, p_agent_id uuid)
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_staff boolean;
begin
  if auth.uid() is null or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid())
     or (p_application_id is null) = (p_agent_id is null) then
    return false;
  end if;

  v_staff := public.apex_has_any_role(array['admin','va_manager','recruiter']);
  if not v_staff and not public.has_role(auth.uid(),'manager') then
    return false;
  end if;

  if p_application_id is not null then
    return exists (
      select 1 from public.applications a where a.id=p_application_id
        and a.terminated_at is null and not coalesce(a.is_duplicate,false)
        and not exists (select 1 from public.agents g where g.source_application_id=a.id)
        and (v_staff or public.can_work_recruiting_application(a.id))
    );
  end if;

  return exists (
    select 1 from public.agents g where g.id=p_agent_id
      and g.status not in ('terminated','inactive')
      and not coalesce(g.is_deactivated,false) and not coalesce(g.is_inactive,false)
      and g.canonical_agent_id is null and not public.is_placeholder_agent(g.agent_code,g.user_id)
      and (v_staff or public.apex_can_read_agent(g.id))
  );
end;
$$;

revoke all on function public.rp_pipeline_can_edit(uuid,uuid), public.rp_pipeline_action(text,text,text) from public,anon;
grant execute on function public.rp_pipeline_can_edit(uuid,uuid), public.rp_pipeline_action(text,text,text) to authenticated;

create or replace view public.v_recruiting_pipeline with (security_barrier=true) as
 SELECT person_key,
    person_type,
    id,
    name,
    phone,
    email,
    instagram,
    lead_source,
    recruiter_id,
    hiring_manager_user_id,
    assigned_va_id,
    raw_status,
    monday_status,
    pipeline_stage_override,
    intent_level,
    expected_start,
    last_contact,
    next_follow_up,
    raw_next_action,
    notes,
    license_status,
    license_progress,
    contracted_at,
    created_at,
    upcoming_interviews,
    stage,
    next_action_display,
    human_last_contact_at,
    last_automated_touch_at,
    (select g.onboarding_stage::text from public.agents g where q.person_type='agent' and g.id=q.id) as agent_onboarding_stage,
    (q.person_type='agent' and (select public.api_is_admin_role() or public.has_role(auth.uid(),'manager'))
      and (select not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid()))
      and public.fn_can_move_hire(q.id) and exists (
        select 1 from public.agents g where g.id=q.id and g.status='active'
          and not coalesce(g.is_deactivated,false) and not coalesce(g.is_inactive,false)
          and g.canonical_agent_id is null
      )) as can_manage_onboarding,
    (q.person_type='applicant'
      and (select not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid()))
      and exists (
      select 1 from public.applications a where a.id=q.id and a.terminated_at is null
        and a.status::text not in ('rejected','disqualified','terminated')
        and (public.api_is_admin_role() or (
          public.has_role(auth.uid(),'manager') and (
            a.hiring_manager_user_id=auth.uid() or exists (
              select 1 from public.agents own where own.user_id=auth.uid()
                and own.canonical_agent_id is null and own.status='active'
                and not coalesce(own.is_deactivated,false) and not coalesce(own.is_inactive,false)
                and own.id in (a.assigned_agent_id,a.referral_manager_id,a.recruiter_id)
            )
          )
        ))
      )) as can_hire,
    public.rp_pipeline_can_edit(
      case when q.person_type='applicant' then q.id end,
      case when q.person_type='agent' then q.id end
    ) as can_edit
   FROM ( WITH app_rows AS (
                 SELECT 'app:'::text || a.id::text AS person_key,
                    'applicant'::text AS person_type,
                    a.id,
                    TRIM(BOTH FROM (COALESCE(a.first_name, ''::text) || ' '::text) || COALESCE(a.last_name, ''::text)) AS name,
                    a.phone,
                    a.email,
                    a.instagram_handle AS instagram,
                    COALESCE(a.utm_source, a.source, a.referral_source) AS lead_source,
                    a.recruiter_id,
                    a.hiring_manager_user_id,
                    a.assigned_va_id,
                    a.status::text AS raw_status,
                    a.monday_status,
                    a.pipeline_stage_override,
                    a.intent_level,
                    a.start_date::text AS expected_start,
                    a.human_last_contact_at AS last_contact,
                    COALESCE(a.next_action_due_at, a.next_action_at, a.next_touch_by) AS next_follow_up,
                    COALESCE(a.next_action, a.next_action_type) AS raw_next_action,
                    a.notes,
                    a.license_status::text AS license_status,
                    a.license_progress::text AS license_progress,
                    a.contracted_at,
                    a.created_at,
                    ( SELECT count(*)::integer AS count
                           FROM interview_events ie
                          WHERE ie.application_id = a.id AND ie.canceled_at IS NULL AND COALESCE(ie.scheduled_at, now()) >= (now() - '1 day'::interval)) AS upcoming_interviews,
                    a.human_last_contact_at,
                    GREATEST(a.last_automated_email_at, ( SELECT max(m.sent_at) AS max
                           FROM next_step_messages m
                          WHERE m.application_id = a.id)) AS last_automated_touch_at
                   FROM applications a
                  WHERE COALESCE(a.is_duplicate, false) = false AND NOT (EXISTS ( SELECT 1
                           FROM agents g
                          WHERE g.source_application_id = a.id))
                ), agent_rows AS (
                 SELECT 'agent:'::text || g.id::text AS person_key,
                    'agent'::text AS person_type,
                    g.id,
                    COALESCE(g.display_name, p.full_name, 'Agent'::text) AS name,
                    p.phone,
                    p.email,
                    NULL::text AS instagram,
                    NULL::text AS lead_source,
                    g.manager_id AS recruiter_id,
                    NULL::uuid AS hiring_manager_user_id,
                    NULL::uuid AS assigned_va_id,
                    g.status::text AS raw_status,
                    g.attendance_status::text AS monday_status,
                    g.pipeline_stage_override,
                    g.intent_level,
                    g.start_date::text AS expected_start,
                    (select max(t.created_at) from public.agent_touches t
                       where t.subject_agent_id=g.id and (t.touch_type='called'
                         or (t.touch_type='manual' and t.reason='recruiting_pipeline_contacted'))) AS last_contact,
                    g.next_action_due_at AS next_follow_up,
                    g.next_action_text AS raw_next_action,
                    g.notes,
                    g.license_status::text AS license_status,
                    g.license_progress::text AS license_progress,
                    g.contracted_at,
                    g.created_at,
                    0 AS upcoming_interviews,
                    NULL::timestamp with time zone AS human_last_contact_at,
                    NULL::timestamp with time zone AS last_automated_touch_at
                   FROM agents g
                     LEFT JOIN profiles p ON p.user_id = g.user_id
                  WHERE NOT is_placeholder_agent(g.agent_code, g.user_id)
                )
         SELECT r.person_key,
            r.person_type,
            r.id,
            r.name,
            r.phone,
            r.email,
            r.instagram,
            r.lead_source,
            r.recruiter_id,
            r.hiring_manager_user_id,
            r.assigned_va_id,
            r.raw_status,
            r.monday_status,
            r.pipeline_stage_override,
            r.intent_level,
            r.expected_start,
            r.last_contact,
            r.next_follow_up,
            r.raw_next_action,
            r.notes,
            r.license_status,
            r.license_progress,
            r.contracted_at,
            r.created_at,
            r.upcoming_interviews,
                CASE
                    WHEN r.pipeline_stage_override IS NOT NULL AND r.pipeline_stage_override <> ''::text THEN r.pipeline_stage_override
                    WHEN r.monday_status = 'no_show'::text THEN 'No Show'::text
                    WHEN r.monday_status = 'showed'::text THEN 'Showed'::text
                    WHEN r.monday_status = 'confirmed'::text THEN 'Confirmed'::text
                    WHEN r.monday_status = 'expected'::text THEN 'Expected Monday'::text
                    WHEN r.person_type = 'agent'::text THEN
                    CASE
                        WHEN r.raw_status = ANY (ARRAY['terminated'::text, 'inactive'::text]) THEN 'Inactive/No Longer With Us'::text
                        WHEN r.raw_status = 'active'::text THEN 'Active Agent'::text
                        ELSE 'Onboarding'::text
                    END
                    ELSE
                    CASE
                        WHEN r.raw_status = ANY (ARRAY['rejected'::text, 'disqualified'::text, 'terminated'::text]) THEN 'Inactive/No Longer With Us'::text
                        WHEN r.raw_status = 'attended_no_show'::text THEN 'No Show'::text
                        WHEN r.raw_status = 'paid'::text THEN 'Ready for Training'::text
                        WHEN r.raw_status = 'contracting'::text AND r.contracted_at IS NOT NULL THEN 'Contracting In Progress'::text
                        WHEN r.raw_status = 'contracting'::text THEN 'Contract Sent'::text
                        WHEN r.raw_status = 'onboarding'::text THEN 'Onboarding'::text
                        WHEN r.raw_status = 'interview'::text THEN 'Interested'::text
                        WHEN r.upcoming_interviews > 0 THEN 'Call Scheduled'::text
                        WHEN r.last_contact IS NOT NULL THEN 'Contacted'::text
                        ELSE 'New Lead'::text
                    END
                END AS stage,
            COALESCE(NULLIF(r.raw_next_action, ''::text),
                CASE
                    WHEN r.pipeline_stage_override IS NOT NULL THEN 'Update status'::text
                    WHEN r.monday_status = 'no_show'::text THEN 'Re-engage / reschedule'::text
                    WHEN r.monday_status = 'showed'::text THEN 'Send onboarding'::text
                    WHEN r.monday_status = 'confirmed'::text THEN 'Confirm Monday attendance'::text
                    WHEN r.monday_status = 'expected'::text THEN 'Confirm Monday'::text
                    WHEN r.raw_status = 'contracting'::text THEN 'Complete contracting'::text
                    WHEN r.raw_status = 'onboarding'::text THEN 'Send onboarding / start training'::text
                    WHEN r.raw_status = 'paid'::text THEN 'Start training'::text
                    WHEN r.person_type = 'agent'::text AND r.raw_status = 'active'::text THEN 'Keep active / check production'::text
                    WHEN r.person_type = 'applicant'::text AND r.raw_status = 'new'::text THEN 'Call prospect / send application link'::text
                    ELSE 'Follow up'::text
                END) AS next_action_display,
            r.human_last_contact_at,
            r.last_automated_touch_at
           FROM ( SELECT app_rows.person_key,
                    app_rows.person_type,
                    app_rows.id,
                    app_rows.name,
                    app_rows.phone,
                    app_rows.email,
                    app_rows.instagram,
                    app_rows.lead_source,
                    app_rows.recruiter_id,
                    app_rows.hiring_manager_user_id,
                    app_rows.assigned_va_id,
                    app_rows.raw_status,
                    app_rows.monday_status,
                    app_rows.pipeline_stage_override,
                    app_rows.intent_level,
                    app_rows.expected_start,
                    app_rows.last_contact,
                    app_rows.next_follow_up,
                    app_rows.raw_next_action,
                    app_rows.notes,
                    app_rows.license_status,
                    app_rows.license_progress,
                    app_rows.contracted_at,
                    app_rows.created_at,
                    app_rows.upcoming_interviews,
                    app_rows.human_last_contact_at,
                    app_rows.last_automated_touch_at
                   FROM app_rows
                UNION ALL
                 SELECT agent_rows.person_key,
                    agent_rows.person_type,
                    agent_rows.id,
                    agent_rows.name,
                    agent_rows.phone,
                    agent_rows.email,
                    agent_rows.instagram,
                    agent_rows.lead_source,
                    agent_rows.recruiter_id,
                    agent_rows.hiring_manager_user_id,
                    agent_rows.assigned_va_id,
                    agent_rows.raw_status,
                    agent_rows.monday_status,
                    agent_rows.pipeline_stage_override,
                    agent_rows.intent_level,
                    agent_rows.expected_start,
                    agent_rows.last_contact,
                    agent_rows.next_follow_up,
                    agent_rows.raw_next_action,
                    agent_rows.notes,
                    agent_rows.license_status,
                    agent_rows.license_progress,
                    agent_rows.contracted_at,
                    agent_rows.created_at,
                    agent_rows.upcoming_interviews,
                    agent_rows.human_last_contact_at,
                    agent_rows.last_automated_touch_at
                   FROM agent_rows) r) q
  WHERE (CURRENT_USER <> ALL (ARRAY['anon'::name, 'authenticated'::name])) OR ( SELECT api_is_staff() AS api_is_staff);

create or replace function public.rp_pipeline_action(p_person_key text, p_action text, p_value text default null)
returns text language plpgsql security definer set search_path to 'public' as $$
declare v_kind text := split_part(p_person_key,':',1);
  v_id uuid := nullif(split_part(p_person_key,':',2),'')::uuid;
  v_stage text;
  v_touch_time timestamptz;
begin
  if v_id is null or v_kind not in ('app','agent') or p_person_key is distinct from v_kind || ':' || v_id::text then
    raise exception 'Invalid recruiting pipeline row' using errcode = '22023';
  end if;
  if not public.rp_pipeline_can_edit(
    case when v_kind='app' then v_id end, case when v_kind='agent' then v_id end
  ) then
    raise exception 'You do not have permission to edit this recruiting row' using errcode = '42501';
  end if;
  if p_action = 'stage' and (p_value is null or p_value not in (
    'clear', 'New Lead', 'Contacted', 'Call Scheduled', 'Interested', 'Confirmed',
    'Expected Monday', 'Showed', 'No Show', 'Contract Sent', 'Contracting In Progress',
    'Inactive/No Longer With Us'
  )) then
    raise exception 'Use hiring or onboarding to change a lifecycle stage' using errcode = '22023';
  end if;
  if p_action='monday' and (v_kind<>'app' or p_value is null or p_value not in ('clear','expected','confirmed','showed','no_show')) then
    raise exception 'Invalid Monday status for this row' using errcode = '22023';
  end if;
  if p_action='intent' and (p_value is null or p_value not in ('clear','hot','warm','cold')) then
    raise exception 'Invalid recruiting intent' using errcode = '22023';
  end if;
  if v_kind='app' then
    if p_action='monday' then update applications set monday_status=nullif(p_value,'clear'), updated_at=now() where id=v_id;
    elsif p_action='stage' then
      update applications set pipeline_stage_override=nullif(p_value,'clear'), updated_at=now() where id=v_id;
      if p_value = 'Contacted' then
        perform public.fn_log_human_contact(v_id, 'manual', 'stage_contacted', auth.uid(), 'recruiting_pipeline_stage');
      end if;
    elsif p_action='intent' then update applications set intent_level=nullif(p_value,'clear'), updated_at=now() where id=v_id;
    elsif p_action='followup' then update applications set next_action_due_at=nullif(p_value,'')::timestamptz, updated_at=now() where id=v_id;
    elsif p_action='contacted' then
      perform public.fn_log_human_contact(v_id, 'manual', 'contacted', auth.uid(), 'recruiting_pipeline');
    elsif p_action='note' and coalesce(btrim(p_value),'')<>'' then update applications set notes=trim(coalesce(notes||E'\n','')||to_char(now(),'MM/DD')||': '||btrim(p_value)), updated_at=now() where id=v_id;
    else raise exception 'unknown action %', p_action; end if;
  elsif v_kind='agent' then
    if p_action='stage' then update agents set pipeline_stage_override=nullif(p_value,'clear'), updated_at=now() where id=v_id;
    elsif p_action='intent' then update agents set intent_level=nullif(p_value,'clear'), updated_at=now() where id=v_id;
    elsif p_action='followup' then update agents set next_action_due_at=nullif(p_value,'')::timestamptz, updated_at=now() where id=v_id;
    elsif p_action='note' and coalesce(btrim(p_value),'')<>'' then update agents set notes=trim(coalesce(notes||E'\n','')||to_char(now(),'MM/DD')||': '||btrim(p_value)), updated_at=now() where id=v_id;
    elsif p_action='contacted' then
      insert into public.agent_touches (subject_agent_id, manager_id, touch_type, reason)
      values (v_id, public.current_agent_id(), 'manual', 'recruiting_pipeline_contacted')
      returning created_at into v_touch_time;
      if v_touch_time is null then raise exception 'Contact was not recorded'; end if;
    else raise exception 'unknown action %', p_action; end if;
  end if;
  select stage into v_stage from v_recruiting_pipeline where person_key=p_person_key;
  if not found then raise exception 'This person is no longer in the pipeline' using errcode = 'P0002'; end if;
  return v_stage;
end $$;
