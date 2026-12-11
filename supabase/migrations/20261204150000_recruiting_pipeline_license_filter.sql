-- Filter before counting and paging. The seven-argument RPC remains compatible.
set lock_timeout = '2s';

-- The existing RLS and staff-only views remain the source of visibility.
create or replace function public.recruiting_pipeline_page(
  p_search text, p_stage text, p_type text, p_monday text, p_active text, p_intent text, p_page integer, p_license text
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if p_license not in ('licensed', 'unlicensed', 'pending') or p_license is null then
    raise exception 'Invalid license filter' using errcode = '22023';
  end if;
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
      and v.license_status = p_license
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

revoke execute on function public.recruiting_pipeline_page(text, text, text, text, text, text, integer, text) from public, anon;
grant execute on function public.recruiting_pipeline_page(text, text, text, text, text, text, integer, text) to authenticated;
