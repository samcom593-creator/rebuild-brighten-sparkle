-- Read exact hire evidence without expanding production history. Both
-- owner reports share the same verified hire dates and admin gate.
create view galaxy_operations.verified_agent_hire_dates with (security_invoker = true) as
    with people as materialized (
      select a.id as member_id, coalesce(m.canonical_agent_id, a.id) as agent_id,
             a.user_id, a.created_at, a.origin, a.agent_code, a.source_application_id,
             a.metadata, a.account_mode
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id = a.id
    ), hire_evidence as (
      select p.agent_id, i.used_at as hired_at
      from public.invite_tokens i join people p on p.member_id = i.used_by_agent_id
      where i.kind = 'hire' and i.used_at is not null
      union all
      select p.agent_id, p.created_at
      from people p
      where coalesce(p.origin, '') <> 'import'
        and coalesce(p.account_mode, 'agent') = 'agent'
        and not public.is_placeholder_agent(p.agent_code, p.user_id)
        and (
          p.origin in ('direct_add', 'hire_link')
          or (p.source_application_id is null
              and coalesce(p.origin, '') <> 'application'
              and coalesce(p.metadata ->> 'created_by_path', '') <> 'self-enroll-course'
              and exists (select 1 from public.outbox_events e
                          where e.aggregate_id = p.member_id and e.event_type = 'agent.hired'))
        )
      union all
      select p.agent_id, greatest(p.created_at, e.scheduled_at)
      from people p
      join public.interview_events e on (e.agent_id = p.member_id or e.application_id = p.source_application_id)
      where e.outcome = 'hired' and e.canceled_at is null and not coalesce(e.is_backfill_duplicate, false)
        and coalesce(p.origin, '') <> 'import'
    ), hires as materialized (
      select agent_id, min(hired_at) as hired_at,
             (min(hired_at) at time zone 'America/Phoenix')::date as hire_day
      from hire_evidence
      where hired_at <= now()
      group by agent_id
    )
select agent_id, hired_at, hire_day from hires;

revoke all on galaxy_operations.verified_agent_hire_dates from public, anon, authenticated;

do $migration$
declare
  v_definition text := pg_get_functiondef('public.owner_production_worklist(date,date)'::regprocedure);
  v_start constant text := '), hire_evidence as (';
  v_end constant text := '), roster as materialized (';
  v_prefix text := split_part(v_definition, v_start, 1);
  v_suffix text := split_part(v_definition, v_end, 2);
begin
  if strpos(v_definition, v_start) = 0 or strpos(v_definition, v_end) <= length(v_prefix)
     or v_suffix = '' then
    raise exception 'Unexpected owner verified hire evidence definition';
  end if;

  execute v_prefix || $shared$), hires as materialized (
      select agent_id, hired_at, hire_day from galaxy_operations.verified_agent_hire_dates
    $shared$ || v_end || v_suffix;
end;
$migration$;

create function public.owner_hire_followup_roster(p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path=public as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end > v_today then
    raise exception 'Invalid hire cohort dates' using errcode = '22023';
  end if;

  return jsonb_build_object('today', v_today, 'hires', (
    select coalesce(jsonb_agg(to_jsonb(r) order by r.needs_followup desc, r.hire_day desc, r.name, r.agent_id), '[]'::jsonb)
    from (
      select a.id as agent_id, coalesce(nullif(btrim(a.display_name), ''), 'Unnamed agent') as name,
             nullif(btrim(m.display_name),'') as manager_name, h.hire_day,
             coalesce(a.license_status::text = 'licensed', false) as licensed,
             coalesce(a.status::text in ('active','pending') and not coalesce(a.is_inactive,false)
               and not coalesce(a.is_deactivated,false) and not public.fn_agent_is_suspended(a.id),false) as active,
             f.next_on as follow_up_on, f.note as follow_up_note,
             f.agent_id is null as needs_followup
      from galaxy_operations.verified_agent_hire_dates h
      join public.agents a on a.id=h.agent_id
      left join public.agents m on m.id=coalesce(a.manager_id,a.invited_by_manager_id)
      left join galaxy_operations.production_followups f on f.agent_id=a.id and f.resolved_at is null
      where h.hire_day between p_start and p_end
        and (a.canonical_agent_id is null or a.canonical_agent_id=a.id)
        and coalesce(a.account_mode,'agent')='agent'
        and not public.is_placeholder_agent(a.agent_code,a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
    ) r
  ));
end;
$fn$;

revoke all on function public.owner_hire_followup_roster(date,date) from public, anon, authenticated;
grant execute on function public.owner_hire_followup_roster(date,date) to authenticated;
