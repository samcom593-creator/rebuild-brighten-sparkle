create schema if not exists galaxy_operations;

create table if not exists galaxy_operations.production_followups (
  agent_id uuid primary key references public.agents(id),
  next_on date not null,
  note text not null check (char_length(note) between 1 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table galaxy_operations.production_followups enable row level security;

create or replace function public.owner_record_production_followup(p_agent_id uuid, p_next_on date, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.agents a where a.id = p_agent_id
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode, 'agent') = 'agent'
      and a.status::text in ('active', 'pending')
      and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
      and not public.fn_agent_is_suspended(a.id)
  ) then
    raise exception 'Agent is unavailable for follow-up' using errcode = '22023';
  end if;
  if p_next_on is null and p_note is null then
    update galaxy_operations.production_followups set resolved_at = now()
    where agent_id = p_agent_id and resolved_at is null;
    return;
  end if;
  if p_next_on is null or p_next_on not between v_today and v_today + 30
     or nullif(btrim(p_note), '') is null or char_length(btrim(p_note)) > 500 then
    raise exception 'Enter a note and a follow-up date within 30 days' using errcode = '22023';
  end if;
  insert into galaxy_operations.production_followups(agent_id, next_on, note, recorded_by)
  values (p_agent_id, p_next_on, btrim(p_note), auth.uid())
  on conflict (agent_id) do update
    set next_on = excluded.next_on, note = excluded.note, recorded_by = excluded.recorded_by, recorded_at = now(), resolved_at = null;
end
$$;

revoke all on function public.owner_record_production_followup(uuid, date, text) from public, anon, authenticated;
grant execute on function public.owner_record_production_followup(uuid, date, text) to authenticated;

-- Owner-attested carrier statement evidence, separate from premium and production.
create table if not exists galaxy_operations.first_commission_receipts (
  agent_id uuid primary key references public.agents(id),
  paid_on date not null,
  statement_ref text not null check (char_length(statement_ref) between 1 and 120),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  voided_at timestamptz
);
alter table galaxy_operations.first_commission_receipts enable row level security;

create or replace function public.owner_record_first_commission(p_agent_id uuid, p_paid_on date, p_statement_ref text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if p_paid_on is null and p_statement_ref is null then
    update galaxy_operations.first_commission_receipts set voided_at = now()
    where agent_id = p_agent_id and voided_at is null;
    return;
  end if;
  if p_paid_on is null or p_paid_on > v_today or nullif(btrim(p_statement_ref), '') is null
     or char_length(btrim(p_statement_ref)) > 120 then
    raise exception 'Enter the paid date and a carrier statement reference' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.agents a
    where a.id = p_agent_id
      and p_paid_on >= (a.created_at at time zone 'America/Phoenix')::date
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode, 'agent') = 'agent'
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ) then
    raise exception 'Payment date or agent record is invalid' using errcode = '22023';
  end if;
  insert into galaxy_operations.first_commission_receipts(agent_id, paid_on, statement_ref, recorded_by)
  values (p_agent_id, p_paid_on, btrim(p_statement_ref), auth.uid())
  on conflict (agent_id) do update
    set paid_on = excluded.paid_on, statement_ref = excluded.statement_ref,
        recorded_by = excluded.recorded_by, recorded_at = now(), voided_at = null;
end
$$;

revoke all on function public.owner_record_first_commission(uuid, date, text) from public, anon, authenticated;
grant execute on function public.owner_record_first_commission(uuid, date, text) to authenticated;

-- One owner read model for the hire cohort and the daily producer follow-up.
create or replace function public.owner_production_worklist(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '8s'
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_goal integer;
  v_weekdays date[];
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end > v_today then
    raise exception 'Invalid hire cohort dates' using errcode = '22023';
  end if;

  select greatest(1, coalesce((select value::integer from public.system_settings
                               where key = 'producer_deal_goal_daily'), 1)) into v_goal;

  -- Retention uses completed Phoenix selling days. The live daily goal is shown separately.
  select array_agg(day order by day desc) into v_weekdays
  from (
    select day::date from generate_series(v_today - 10, v_today - 1, interval '1 day') day
    where extract(isodow from day) < 6 order by day desc limit 5
  ) recent_days;

  return (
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
    ), roster as materialized (
      select a.id, coalesce(nullif(btrim(a.display_name), ''), 'Unnamed agent') as name,
             nullif(btrim(manager.display_name), '') as manager_name,
             a.license_status::text = 'licensed' as licensed,
             coalesce(cardinality(a.license_states), 0) > 0 as has_license_state,
             coalesce(a.onboarding_stage::text, '') as onboarding_stage,
             case when coalesce(a.is_deactivated, false) or coalesce(a.is_inactive, false)
                         or a.status::text in ('inactive', 'terminated', 'deactivated', 'suspended')
                    then 'Exited'
                  when public.fn_agent_is_suspended(a.id) then 'Access suspended'
             end as inactive_reason
      from public.agents a
      left join public.agents manager on manager.id = coalesce(a.manager_id, a.invited_by_manager_id)
      where (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
        and coalesce(a.account_mode, 'agent') = 'agent'
        and not public.is_placeholder_agent(a.agent_code, a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
    ), daily_deals as materialized (
      select r.id as agent_id, p.posted_date, count(*)::int as deals
      from public.v_production_canonical p
      join people i on i.member_id = p.agent_id
      join roster r on r.id = i.agent_id
      where p.posted_date <= v_today
        and p.origin is distinct from 'external_daily_gap'
        and (p.posted_date > v_today - 30 or exists (
          select 1 from hires h
          where h.agent_id = r.id and p.posted_date >= h.hire_day
        ))
      group by r.id, p.posted_date
    ), producer_pace as materialized (
      select d.agent_id, max(d.posted_date) as last_deal,
             coalesce(sum(d.deals) filter (where d.posted_date = v_today), 0)::int as deals_today,
             count(*) filter (where d.posted_date = any(v_weekdays) and d.deals >= v_goal)::int as hit_days,
             count(*) filter (where d.posted_date = any(v_weekdays[1:3]))::int as deal_days_recent
      from daily_deals d where d.posted_date > v_today - 30
      group by d.agent_id
    ), hire_deals as materialized (
      select h.agent_id, min(d.posted_date) as first_deal,
             count(*) filter (where d.posted_date = any(v_weekdays) and d.deals >= v_goal)::int as hit_days
      from hires h join daily_deals d on d.agent_id = h.agent_id and d.posted_date >= h.hire_day
      group by h.agent_id
    ), ledger_pay as materialized (
      select h.agent_id, min(l.actual_paid_date) as paid_day
      from public.commission_ledger l
      join people i on i.member_id = l.agent_id
      join hires h on h.agent_id = i.agent_id
      join public.deals d on d.id = l.deal_id
      where l.status = 'paid' and l.amount > 0
        and l.actual_paid_date between h.hire_day and v_today
        and (d.posted_at at time zone 'America/Phoenix')::date >= h.hire_day
      group by h.agent_id
    ), first_pay as materialized (
      select h.agent_id, least(l.paid_day, r.paid_on) as paid_day,
             r.paid_on as recorded_paid_day, r.statement_ref
      from hires h
      left join ledger_pay l on l.agent_id = h.agent_id
      left join galaxy_operations.first_commission_receipts r
        on r.agent_id = h.agent_id and r.voided_at is null and r.paid_on between h.hire_day and v_today
      where l.paid_day is not null or r.paid_on is not null
    ), cohort as materialized (
      select h.*, r.name, r.manager_name, r.licensed, r.has_license_state, r.onboarding_stage, r.inactive_reason,
             b.first_deal, pay.paid_day, pay.recorded_paid_day, pay.statement_ref, coalesce(b.hit_days, 0) as hit_days,
             (h.hire_day between p_start and p_end) as in_range
      from hires h join roster r on r.id = h.agent_id
      left join hire_deals b on b.agent_id = h.agent_id
      left join first_pay pay on pay.agent_id = h.agent_id
      where h.hire_day between p_start and p_end
         or (h.hire_day < p_start and r.inactive_reason is null and (pay.paid_day is null or coalesce(b.hit_days, 0) < 3
              or exists (select 1 from galaxy_operations.production_followups f where f.agent_id = h.agent_id and f.resolved_at is null)))
    ), hire_rows as (
      select c.agent_id, c.name, c.manager_name, c.licensed, c.has_license_state, c.onboarding_stage, c.inactive_reason,
             c.hired_at, c.hire_day, v_today - c.hire_day + 1 as hire_age, c.in_range, c.first_deal, c.paid_day, c.recorded_paid_day, c.statement_ref, c.hit_days,
             calendar.days[2] as field_due, calendar.days[3] as deal_due,
             least((field.first_call at time zone 'America/Phoenix')::date, c.first_deal) as field_day,
             field.calls_7d, hc.contracting_state, hc.lead_grant_at, f.next_on as follow_up_on, f.note as follow_up_note,
             training.required_complete as training_complete
      from cohort c
      cross join lateral (
        select array_agg(d::date order by d) as days
        from generate_series(c.hire_day, c.hire_day + 6, interval '1 day') d
        where extract(isodow from d) < 6
      ) calendar
      left join galaxy_operations.production_followups f on f.agent_id = c.agent_id and f.resolved_at is null
      left join public.v_licensed_hire_clock hc on hc.agent_id = c.agent_id
      left join public.v_training_required_completion training on training.agent_id = c.agent_id
      cross join lateral (
        select min(at_time) as first_call,
               count(*) filter (where at_time >= now() - interval '7 days')::int as calls_7d
        from (
          select rm.call_started_at as at_time
          from people i join public.readymode_dialer_calls rm on rm.agent_id = i.member_id
          where i.agent_id = c.agent_id and rm.call_started_at >= c.hired_at and rm.call_started_at <= now()
          union all
          select e.at
          from public.lead_bundle_events e
          where e.actor in (select i.user_id from people i where i.agent_id = c.agent_id)
            and e.action = 'status' and e.detail ->> 'status' in ('callback', 'appointment', 'sold', 'not_interested', 'do_not_call')
            and e.at >= c.hired_at and e.at <= now()
        ) signals
      ) field
    )
    select jsonb_build_object(
      'today', v_today,
      'deals_goal', v_goal,
      'licensed_hires_today', (select count(*) from hires h join roster r on r.id = h.agent_id
                               where h.hire_day = v_today and r.licensed),
      'producers_at_goal_today', (select count(*) from producer_pace p join roster r on r.id = p.agent_id
                                  where p.deals_today >= v_goal and r.licensed and r.inactive_reason is null),
      'has_verified_payouts', exists (select 1 from public.commission_ledger
                                      where status = 'paid' and amount > 0 and actual_paid_date is not null),
      'production_degraded', exists (select 1 from public.v_production_origin_freshness where upper(verdict) in ('DARK', 'DYING')),
      'hires', coalesce((select jsonb_agg(to_jsonb(h) order by h.hired_at desc) from hire_rows h), '[]'::jsonb),
      'producers', coalesce((select jsonb_agg(jsonb_build_object(
        'agent_id', p.agent_id, 'name', r.name, 'manager_name', r.manager_name, 'last_deal', p.last_deal,
        'deals_today', p.deals_today, 'hit_days', p.hit_days, 'deal_days_recent', p.deal_days_recent,
        'follow_up_on', f.next_on, 'follow_up_note', f.note
      ) order by p.deal_days_recent, p.last_deal, r.name)
        from producer_pace p join roster r on r.id = p.agent_id
        left join galaxy_operations.production_followups f on f.agent_id = p.agent_id and f.resolved_at is null
        where r.inactive_reason is null and r.licensed and (p.hit_days < 5 or f.next_on is not null)), '[]'::jsonb)
    )
  );
end
$$;

revoke all on function public.owner_production_worklist(date, date) from public, anon, authenticated;
grant execute on function public.owner_production_worklist(date, date) to authenticated;
