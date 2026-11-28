-- The existing RLS and staff-only views remain the source of visibility.
create or replace function public.recruiting_pipeline_page(
  p_search text, p_stage text, p_type text, p_monday text, p_active text, p_intent text, p_page integer
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if public.api_is_staff() is not true then
    raise exception 'Recruiting staff access required' using errcode = '42501';
  end if;

  with visible as materialized (
    select id, person_key, person_type, name, phone, email, instagram, lead_source, stage,
      monday_status, expected_start, last_contact, next_follow_up, next_action_display,
      notes, license_status, raw_status, intent_level, pipeline_stage_override,
      agent_onboarding_stage, can_manage_onboarding, can_hire, can_edit
    from public.v_recruiting_pipeline
  ), matching as materialized (
    select * from visible v
    where (p_active <> 'open' or v.stage is distinct from 'Inactive/No Longer With Us')
      and (p_active <> 'inactive' or v.stage = 'Inactive/No Longer With Us')
      and (p_stage = '' or v.stage = p_stage or
        (p_stage = 'contracting' and v.stage in ('Contract Sent', 'Contracting In Progress')))
      and (p_type = '' or v.person_type = p_type)
      and (p_monday = '' or v.monday_status = p_monday)
      and (p_intent = '' or v.intent_level = p_intent)
      and strpos(lower(concat(v.name, ' ', v.phone, ' ', v.email, ' ', v.instagram, ' ', v.lead_source)), lower(p_search)) > 0
  ), ordered as (
    select m.*, case m.stage
      when 'Expected Monday' then 0 when 'Confirmed' then 0
      when 'Showed' then 1 when 'No Show' then 1
      when 'Contract Sent' then 2 when 'Contracting In Progress' then 2
      when 'Onboarding' then 3 when 'Ready for Training' then 3
      when 'Interested' then 4 when 'Call Scheduled' then 4
      when 'Active Agent' then 5 when 'Contacted' then 6 when 'New Lead' then 7
      when 'Inactive/No Longer With Us' then 99 else 8 end as priority
    from matching m
  ), bounds as (
    select count(*) as total, least(greatest(p_page, 0), greatest((count(*) - 1) / 50, 0)) as page
    from matching
  ), page_rows as (
    select * from ordered o
    order by o.priority, o.last_contact desc nulls last, o.person_key
    limit 50 offset (select page * 50 from bounds)
  )
  select jsonb_build_object('total', b.total, 'offset', b.page * 50, 'rows',
    coalesce((select jsonb_agg(to_jsonb(r) - 'priority' order by r.priority, r.last_contact desc nulls last, r.person_key)
      from page_rows r), '[]'::jsonb), 'counts', (select jsonb_build_object(
      'total', count(*),
      'expected', count(*) filter (where person_type = 'applicant' and monday_status = 'expected'),
      'confirmed', count(*) filter (where person_type = 'applicant' and monday_status = 'confirmed'),
      'showed', count(*) filter (where person_type = 'applicant' and monday_status = 'showed'),
      'noshow', count(*) filter (where person_type = 'applicant' and monday_status = 'no_show'),
      'onboarding', count(*) filter (where stage = 'Onboarding'),
      'contracting', count(*) filter (where stage in ('Contract Sent', 'Contracting In Progress')),
      'active', count(*) filter (where stage = 'Active Agent')
    ) from visible)) into result
  from bounds b;
  return result;
end;
$$;

create or replace function public.email_delivery_log_page(
  p_search text, p_status text, p_template text, p_page integer
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if public.has_role(auth.uid(), 'admin') is not true then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  with visible as materialized (
    select id, template, recipient_email, subject, status, error, retries, related_record_id, sent_at, created_at
    from public.email_delivery_log
  ), matching as materialized (
    select * from visible v
    where (p_status = 'all' or v.status = p_status or
      (p_status = 'unknown' and v.status not in ('queued', 'sent', 'delivered', 'bounced', 'failed')))
      and (p_template is null or v.template = p_template)
      and (strpos(lower(v.recipient_email), lower(p_search)) > 0
        or strpos(lower(coalesce(v.subject, '')), lower(p_search)) > 0
        or strpos(lower(v.template), lower(p_search)) > 0
        or strpos(lower(coalesce(v.error, '')), lower(p_search)) > 0)
  ), bounds as (
    select count(*) as total, least(greatest(p_page, 0), greatest((count(*) - 1) / 50, 0)) as page
    from matching
  ), page_rows as (
    select * from matching m
    order by m.created_at desc, m.id desc
    limit 50 offset (select page * 50 from bounds)
  )
  select jsonb_build_object('total', b.total, 'offset', b.page * 50, 'rows',
    coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc) from page_rows r), '[]'::jsonb),
    'stats', (select jsonb_build_object('total', count(*),
      'queued', count(*) filter (where status = 'queued'),
      'sent', count(*) filter (where status = 'sent'),
      'delivered', count(*) filter (where status = 'delivered'),
      'bounced', count(*) filter (where status = 'bounced'),
      'failed', count(*) filter (where status = 'failed'),
      'unknown', count(*) filter (where status not in ('queued', 'sent', 'delivered', 'bounced', 'failed'))
    ) from visible),
    'templates', (select coalesce(jsonb_agg(distinct template order by template), '[]'::jsonb) from visible)
  ) into result from bounds b;
  return result;
end;
$$;

create or replace function public.hiring_pipeline_page(
  p_search text, p_state text, p_filters text[], p_pages jsonb
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  viewer_admin boolean := coalesce(public.has_role(viewer, 'admin'), false);
  downline_ids uuid[] := '{}'::uuid[];
  result jsonb;
begin
  if not coalesce(viewer_admin or public.has_role(viewer, 'manager'), false) then
    raise exception 'Hiring staff access required' using errcode = '42501';
  end if;

  if not viewer_admin then
    begin
      select coalesce(array_agg(agent_id), '{}'::uuid[]) into downline_ids from public.my_downline_agent_ids();
    exception when others then
      raise exception using message = 'Could not load your team scope.', errcode = sqlstate;
    end;
  end if;

  with visible as materialized (
    select a.id, a.first_name, a.last_name, a.email, a.phone, a.state, a.status,
      a.ai_score_tier, a.license_status, a.license_progress, a.last_response_at, a.updated_at,
      a.created_at, a.last_contacted_at, a.first_contact_attempt_at, a.contacted_at,
      a.contracted_at, a.course_purchased_at, a.test_scheduled_date, a.exam_passed_at,
      a.licensed_at, a.referral_source,
      coalesce(a.last_response_at, a.updated_at, a.created_at) as activity_at,
      case upper(a.ai_score_tier) when 'A' then 4 when 'B' then 3 when 'C' then 2 when 'D' then 1 else 0 end as tier_rank,
      case
        when a.license_status = 'licensed' or a.license_progress = 'licensed' then 'licensed'
        when a.license_progress in ('passed_test', 'fingerprints_done', 'waiting_on_license') then 'passed_test'
        when a.license_progress in ('finished_course', 'test_scheduled') then 'finished_course'
        when a.license_progress = 'course_purchased' then 'course_purchased'
        when a.contracted_at is not null then 'contracted'
        when a.contacted_at is not null or a.first_contact_attempt_at is not null then 'contacted'
        else 'new'
      end as stage
    from public.applications a
    where a.terminated_at is null and (
      viewer_admin or a.hiring_manager_user_id = viewer or a.assigned_agent_id = any(downline_ids)
      or a.referral_manager_id = any(downline_ids) or a.recruiter_id = any(downline_ids)
    )
  ), matching as materialized (
    select * from visible v
    where strpos(lower(concat(v.first_name, ' ', v.last_name, ' ', v.email, ' ', v.phone, ' ', v.state)), lower(p_search)) > 0
      and (p_state = '' or starts_with(upper(v.state), upper(p_state)))
      and (not ('stalled' = any(p_filters)) or v.activity_at <= now() - interval '7 days')
      and (not ('has_phone' = any(p_filters)) or nullif(v.phone, '') is not null)
      and (not ('top_tier' = any(p_filters)) or upper(v.ai_score_tier) in ('A', 'B'))
      and (not ('in_licensing' = any(p_filters)) or v.license_progress in ('course_purchased', 'finished_course', 'test_scheduled', 'passed_test'))
      and (not ('no_contact_7d' = any(p_filters)) or v.last_contacted_at is null or v.last_contacted_at <= now() - interval '7 days')
      and (not ('uncalled' = any(p_filters)) or (v.first_contact_attempt_at is null and v.created_at <= now() - interval '24 hours'))
      and (not ('this_week' = any(p_filters)) or v.created_at > now() - interval '7 days')
  ), ranked as (
    select m.*, row_number() over (partition by m.stage order by
      greatest(0, floor(extract(epoch from (now() - m.activity_at)) / 86400)) desc,
      m.tier_rank desc, m.created_at desc, m.id) as row_num
    from matching m
  ), stage_totals as (
    select stage, count(*) as total from matching group by stage
  ), stage_pages as (
    select s.stage, s.total, least(greatest((p_pages->>s.stage)::integer, 0), (s.total - 1) / 25) * 25 as page_offset
    from stage_totals s
  )
  select jsonb_build_object(
    'stages', (select coalesce(jsonb_object_agg(s.stage, jsonb_build_object('total', s.total, 'offset', s.page_offset,
      'rows', (select jsonb_agg(to_jsonb(r) - array['row_num', 'tier_rank', 'activity_at'] order by r.row_num)
        from ranked r where r.stage = s.stage and r.row_num between s.page_offset + 1 and s.page_offset + 25))), '{}'::jsonb)
      from stage_pages s),
    'total', (select count(*) from matching),
    'counts', (select jsonb_build_object('total', count(*),
      'stalled', count(*) filter (where activity_at <= now() - interval '7 days'),
      'uncalled', count(*) filter (where first_contact_attempt_at is null and created_at <= now() - interval '24 hours'),
      'thisWeek', count(*) filter (where created_at > now() - interval '7 days')) from visible)
  ) into result;
  return result;
end;
$$;

revoke execute on function public.recruiting_pipeline_page(text, text, text, text, text, text, integer) from public, anon;
revoke execute on function public.email_delivery_log_page(text, text, text, integer) from public, anon;
revoke execute on function public.hiring_pipeline_page(text, text, text[], jsonb) from public, anon;
grant execute on function public.recruiting_pipeline_page(text, text, text, text, text, text, integer) to authenticated;
grant execute on function public.email_delivery_log_page(text, text, text, integer) to authenticated;
grant execute on function public.hiring_pipeline_page(text, text, text[], jsonb) to authenticated;
