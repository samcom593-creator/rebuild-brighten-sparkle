-- Confirmed hires and onboarding obligations use the same verified hire dates as the owner dashboard.
-- These are all-day calendar markers. They do not create appointments, reserve time, or send invitations.
create or replace function public.owner_hire_calendar_window(p_from date, p_to date)
returns table (event_id text, event_date date, event_at timestamptz, kind text, title text,
               subtitle text, person_name text, status text, ref_id text, link text)
language plpgsql stable security definer set search_path = public
as $fn$
declare
  v_today date := public.fn_phoenix_today();
begin
  if auth.uid() is null or not public.apex_is_admin() then return; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then return; end if;

  return query
  with hires as materialized (
    select a.id, h.hire_day, a.source_application_id, a.onboarding_completed_at,
      coalesce(nullif(btrim(a.display_name), ''), 'Unnamed agent') as name,
      nullif(btrim(m.display_name), '') as manager_name,
      coalesce(a.status::text in ('active','pending') and not coalesce(a.is_inactive,false)
        and not coalesce(a.is_deactivated,false) and not public.fn_agent_is_suspended(a.id), false) as active,
      f.next_on, f.note as followup_note,
      h.hire_day + case extract(isodow from h.hire_day)::int when 5 then 3 when 6 then 2 else 1 end as default_due
    from galaxy_operations.verified_agent_hire_dates h
    join public.agents a on a.id = h.agent_id
    left join public.agents m on m.id = coalesce(a.manager_id, a.invited_by_manager_id)
    left join galaxy_operations.production_followups f on f.agent_id = a.id and f.resolved_at is null
    where h.hire_day <= p_to
      and (h.hire_day >= least(p_from, v_today - 45) or f.next_on between p_from and p_to
        or (f.next_on <= v_today and v_today between p_from and p_to))
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode, 'agent') = 'agent'
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ), obligations as (
    select h.*, coalesce(h.next_on, h.default_due) as due,
      greatest(coalesce(h.next_on, h.default_due), v_today) as display_day
    from hires h
    where h.active and (
      h.next_on is not null or (
        h.hire_day >= v_today - 45 and h.onboarding_completed_at is null
        and not exists (
          select 1 from public.interview_events ie
          where (ie.agent_id = h.id or ie.application_id = h.source_application_id)
            and ie.call_track = 'onboarding' and ie.canceled_at is null
            and not coalesce(ie.is_backfill_duplicate, false)
            and (ie.outcome = 'completed' or (ie.scheduled_at >= now() and ie.outcome is null))
        )
      )
    )
  )
  select 'verified-hire:' || h.id::text, h.hire_day, h.hire_day::timestamp at time zone 'America/Phoenix',
    'verified_hire', 'Hired: ' || h.name,
    coalesce('Manager: ' || h.manager_name, 'Manager unassigned'),
    h.name, 'confirmed', h.id::text, null::text
  from hires h
  where h.hire_day between p_from and p_to

  union all

  select 'hire-check-in:' || h.id::text, h.display_day, h.display_day::timestamp at time zone 'America/Phoenix',
    'hire_check_in', 'Onboarding check-in: ' || h.name,
    concat_ws(' · ', case when h.due < v_today then 'Overdue since ' || to_char(h.due, 'Mon FMDD') else 'Follow-up due' end,
      h.followup_note, coalesce('Manager: ' || h.manager_name, 'Manager unassigned')),
    h.name, case when h.due < v_today then 'overdue' else 'pending' end, h.id::text, null::text
  from obligations h
  where h.display_day between p_from and p_to;
end;
$fn$;

revoke all on function public.owner_hire_calendar_window(date,date) from public, anon, authenticated;
grant execute on function public.owner_hire_calendar_window(date,date) to authenticated;

-- Keep the existing calendar invoker and aggregate count path. The helper has its own owner gate.
do $migration$
declare
  v_body text := pg_get_functiondef('public.calendar_window(date,date,text[])'::regprocedure);
  v_anchor constant text := '  ) q(event_id, event_date, event_at, kind, title, subtitle, person_name, status, ref_id, link)';
begin
  if length(v_body) - length(replace(v_body, v_anchor, '')) <> length(v_anchor) then
    raise exception 'Unexpected calendar window definition';
  end if;
  execute replace(v_body, v_anchor, $snippet$
    union all
    select h.* from public.owner_hire_calendar_window(p_from, p_to) h
    where p_kinds is null or p_kinds && array['verified_hire', 'hire_check_in']::text[]
  $snippet$ || v_anchor);
end;
$migration$;
