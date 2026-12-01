-- Separate meeting rolls share the existing workday roster, visibility, marks, and audit trail.
alter table public.agent_attendance_events
  add column if not exists attendance_type public.attendance_type not null default 'workday';

create or replace function public.fn_team_meeting_expected(
  p_agent uuid, p_application uuid, p_date date, p_kind text, p_stage text, p_weekdays smallint[]
) returns boolean
language sql stable security invoker set search_path = public
as $fn$
  select case
    when p_kind = 'onboarded_meeting' then exists (
      select 1 from public.interview_events e
      where e.call_track = 'onboarding'
        and e.canceled_at is null and not coalesce(e.is_backfill_duplicate, false)
        and (e.agent_id = p_agent or e.application_id = p_application)
        and e.scheduled_at >= p_date::timestamp at time zone 'America/Phoenix'
        and e.scheduled_at < (p_date + 1)::timestamp at time zone 'America/Phoenix'
    )
    when extract(isodow from p_date) > 5 then false
    when p_kind = 'training' and p_stage is not null and p_stage <> 'training' then false
    when p_weekdays is null or (p_kind = 'training' and p_stage is null) then null
    else extract(isodow from p_date)::smallint = any(p_weekdays)
  end;
$fn$;
revoke all on function public.fn_team_meeting_expected(uuid,uuid,date,text,text,smallint[]) from public, anon, authenticated;

create or replace function public.team_meeting_attendance_day(p_date date, p_kind text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $fn$
declare
  v_all boolean := public.fn_team_reader();
  v_today date := public.fn_phoenix_today();
  v_dow int := extract(isodow from p_date)::int;
  v_people jsonb;
begin
  if p_date is null or p_date < v_today - 400 or p_date > v_today + 30
    or p_kind is null or p_kind not in ('agency_meeting', 'training', 'onboarded_meeting') then
    raise exception 'Invalid meeting attendance date or type' using errcode = '22023';
  end if;
  with roster as materialized (
    select a.id as agent_id, a.source_application_id, coalesce(pr.full_name, a.display_name, 'Name not on file') as display_name,
           nullif(pr.email, '') as email, s.stage, public.fn_work_weekdays_on(a.id, p_date) as weekdays
    from public.fn_team_population() p
    join public.agents a on a.id = p.agent_id
    left join public.profiles pr on pr.user_id = a.user_id
    left join public.agent_stage s on s.agent_id = a.id
    where (v_all or public.apex_can_read_agent(a.id))
      and coalesce(a.start_date, (a.created_at at time zone 'America/Phoenix')::date) <= p_date
  ), marked as materialized (
    select r.*, at.status::text as mark, at.updated_at, at.marked_by, at.note,
      case when at.marked_by is not null and at.was_scheduled is not null then at.was_scheduled
        else public.fn_team_meeting_expected(r.agent_id, r.source_application_id, p_date, p_kind, r.stage, r.weekdays)
      end as scheduled
    from roster r left join public.agent_attendance at
      on at.agent_id = r.agent_id and at.attendance_date = p_date
      and at.attendance_type = p_kind::public.attendance_type
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'agent_id', m.agent_id, 'display_name', m.display_name, 'email', m.email,
    'stage', m.stage, 'stage_label', public.fn_stage_label(m.stage), 'weekdays', to_jsonb(m.weekdays),
    'expected', case m.scheduled when true then 'yes' when false then 'no' else 'unknown' end,
    'status', coalesce(m.mark, 'unmarked'), 'marked_at', m.updated_at, 'note', m.note,
    'marked_by_name', (select coalesce(a.display_name, 'a team member') from public.agents a
      where a.user_id = m.marked_by order by a.created_at, a.id limit 1)
  ) order by m.scheduled desc nulls last, m.display_name, m.agent_id), '[]'::jsonb)
  into v_people from marked m;

  return jsonb_build_object('ok', true, 'date', p_date, 'is_today', p_date = v_today, 'weekday', v_dow,
    'people', v_people, 'summary', (
      select jsonb_build_object(
        'total', count(*),
        'expected', count(*) filter (where e->>'expected' = 'yes'),
        'present', count(*) filter (where e->>'status' = 'present'),
        'absent', count(*) filter (where e->>'status' = 'absent'),
        'excused', count(*) filter (where e->>'status' = 'excused'),
        'unmarked', count(*) filter (where e->>'expected' = 'yes' and e->>'status' = 'unmarked'),
        'not_scheduled', count(*) filter (where e->>'expected' = 'no'),
        'schedule_not_set', count(*) filter (where e->>'expected' = 'unknown'))
      from jsonb_array_elements(v_people) e
    ));
end;
$fn$;

create or replace function public.set_meeting_attendance(
  p_agent_id uuid, p_date date, p_kind text, p_status text, p_expected text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_today date := public.fn_phoenix_today();
  v_canon uuid := coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id);
  v_kind public.attendance_type;
  v_current text;
  v_weekdays smallint[];
  v_scheduled boolean;
  v_stage text;
  v_application uuid;
  v_note text := nullif(btrim(p_note), '');
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('agency_meeting', 'training', 'onboarded_meeting')
    or p_status is null or p_status not in ('present', 'absent', 'excused', 'unmarked')
    or (p_expected is not null and p_expected not in ('present', 'absent', 'excused', 'unmarked'))
    or p_date is null or p_date not between v_today - 400 and v_today or length(v_note) > 500 then
    raise exception 'Invalid meeting attendance mark' using errcode = '22023';
  end if;
  if not (public.apex_is_admin() or (public.has_role(v_uid, 'manager')
    and public.apex_can_read_agent(p_agent_id) and public.apex_can_read_agent(v_canon))) then
    raise exception 'Not authorized for this agent' using errcode = '42501';
  end if;
  select a.source_application_id, s.stage, public.fn_work_weekdays_on(a.id, p_date)
    into v_application, v_stage, v_weekdays
    from public.fn_team_population() p join public.agents a on a.id = p.agent_id
    left join public.agent_stage s on s.agent_id = a.id
    where a.id = v_canon and coalesce(a.start_date, (a.created_at at time zone 'America/Phoenix')::date) <= p_date;
  if not found then raise exception 'Person is outside this meeting roster' using errcode = 'P0002'; end if;

  v_kind := p_kind::public.attendance_type;
  perform pg_advisory_xact_lock(hashtextextended(v_canon::text || ':att:' || p_date::text || ':' || p_kind, 9));
  select status::text into v_current from public.agent_attendance
   where agent_id = v_canon and attendance_date = p_date and attendance_type = v_kind;
  v_current := coalesce(v_current, 'unmarked');
  if p_expected is not null and p_expected is distinct from v_current then
    return jsonb_build_object('ok', false, 'conflict', true, 'status', v_current);
  end if;
  if p_status = v_current then return jsonb_build_object('ok', true, 'status', v_current, 'changed', false); end if;

  v_scheduled := public.fn_team_meeting_expected(v_canon, v_application, p_date, p_kind, v_stage, v_weekdays);
  if p_status = 'unmarked' then
    delete from public.agent_attendance where agent_id = v_canon and attendance_date = p_date and attendance_type = v_kind;
  else
    insert into public.agent_attendance (agent_id, attendance_date, attendance_type, status, marked_by,
      stage_at_mark, was_scheduled, schedule_weekdays, note)
    values (v_canon, p_date, v_kind, p_status::public.attendance_mark, v_uid, v_stage, v_scheduled, v_weekdays, v_note)
    on conflict (agent_id, attendance_date, attendance_type) do update
    set status = excluded.status, marked_by = excluded.marked_by, updated_at = now(),
      stage_at_mark = excluded.stage_at_mark, was_scheduled = excluded.was_scheduled,
      schedule_weekdays = excluded.schedule_weekdays, note = excluded.note;
  end if;
  insert into public.agent_attendance_events
    (agent_id, attendance_date, attendance_type, from_status, to_status, was_scheduled, stage_at_mark, note, acted_by)
  values (v_canon, p_date, v_kind, v_current, p_status, v_scheduled, v_stage, v_note, v_uid);
  return jsonb_build_object('ok', true, 'status', p_status, 'changed', true);
end;
$fn$;

create or replace function public.set_meeting_attendance_bulk(p_date date, p_kind text, p_agent_ids uuid[], p_status text)
returns jsonb
language plpgsql security definer set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_result jsonb;
  v_applied int := 0;
  v_skipped int := 0;
  v_denied int := 0;
begin
  if v_uid is null or not (public.apex_is_admin() or public.has_role(v_uid, 'manager')) then
    raise exception 'Meeting attendance editor required' using errcode = '42501';
  end if;
  if p_agent_ids is null or cardinality(p_agent_ids) not between 1 and 200
     or p_status is null or p_status not in ('present', 'absent', 'excused') then
    raise exception 'Select 1–200 people and a meeting attendance mark' using errcode = '22023';
  end if;
  for v_id in select distinct x from unnest(p_agent_ids) x order by x loop
    begin
      v_result := public.set_meeting_attendance(v_id, p_date, p_kind, p_status, 'unmarked');
      if (v_result->>'changed')::boolean then v_applied := v_applied + 1;
      else v_skipped := v_skipped + 1; end if;
    exception when insufficient_privilege or no_data_found then v_denied := v_denied + 1;
    end;
  end loop;
  return jsonb_build_object('ok', true, 'applied', v_applied, 'skipped_already_marked', v_skipped, 'denied', v_denied);
end;
$fn$;

revoke all on function public.team_meeting_attendance_day(date,text),
  public.set_meeting_attendance(uuid,date,text,text,text,text),
  public.set_meeting_attendance_bulk(date,text,uuid[],text) from public, anon, authenticated;
grant execute on function public.team_meeting_attendance_day(date,text),
  public.set_meeting_attendance(uuid,date,text,text,text,text),
  public.set_meeting_attendance_bulk(date,text,uuid[],text) to authenticated;
