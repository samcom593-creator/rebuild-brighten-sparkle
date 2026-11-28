create or replace function public.recruit_sla_queue_page(
  p_mine boolean, p_state text, p_search text, p_page integer
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if auth.uid() is null or (public.api_is_staff() or public.calendar_is_scheduling_staff()) is not true then
    raise exception 'Recruiting queue access required' using errcode = '42501';
  end if;

  with visible as materialized (
    select q.application_id, q.first_name, q.state, q.license_status, q.created_at, q.age_business_minutes,
      q.sla_state, q.owner_user_id, q.owner_first_name, q.human_last_contact_at, q.last_automated_touch_at,
      q.call_no_outcome_at, q.next_action, q.next_action_due_at, q.owner_alerted_at, q.post_deploy, q.email_bounced_at, q.sort_rank
    from public.v_recruit_sla_queue q
    where not p_mine or q.owner_user_id = auth.uid()
  ), matching as materialized (
    select * from visible v
    where (p_state = 'ALL' or v.sla_state = p_state)
      and strpos(lower(concat(v.first_name, ' ', v.state, ' ', v.owner_first_name)), lower(p_search)) > 0
  ), bounds as (
    select count(*) as total, least(greatest(p_page, 0), greatest((count(*) - 1) / 8, 0)) as page
    from matching
  ), page_rows as (
    select * from matching m
    order by m.sort_rank, m.created_at, m.application_id
    limit 8 offset (select page * 8 from bounds)
  )
  select jsonb_build_object('total', b.total, 'offset', b.page * 8,
    'rows', coalesce((select jsonb_agg(to_jsonb(r) order by r.sort_rank, r.created_at, r.application_id) from page_rows r), '[]'::jsonb),
    'waiting', (select count(*) from visible),
    'counts', coalesce((select jsonb_object_agg(s.sla_state, s.total) from (
      select sla_state, count(*) as total from visible group by sla_state
    ) s), '{}'::jsonb)) into result
  from bounds b;
  return result;
end;
$$;

revoke execute on function public.recruit_sla_queue_page(boolean, text, text, integer) from public, anon;
grant execute on function public.recruit_sla_queue_page(boolean, text, text, integer) to authenticated;
