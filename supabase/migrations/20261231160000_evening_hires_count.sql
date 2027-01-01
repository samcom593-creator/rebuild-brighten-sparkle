-- Recruiting badges are swept once a day at 6:15 PM Phoenix and only looked at that same day, so anyone hired later
-- that evening was never counted: on 2026-12-09 a recruiter hired 8 people and the team was told 2.
-- Each sweep now also settles the day before (and, on the 1st, the month before).
-- A catch-up post names its day or month through payload.when; a smaller badge never follows a bigger one.
create or replace function public.fn_sweep_recruiting_milestones(p_period text default 'day'::text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_current date;
  v_bucket date;
  v_new int := 0;
  r record;
  v_tier jsonb;
begin
  if p_period not in ('day','month') then
    raise exception 'p_period must be day or month, got %', p_period;
  end if;

  v_current := date_trunc(p_period, v_today::timestamp)::date;

  for v_bucket in
    select distinct date_trunc(p_period, d::timestamp)::date
    from unnest(array[v_today - 1, v_today]) d
    order by 1
  loop
    for r in
      select coalesce(a.invited_by_manager_id, a.manager_id) as recruiter_id,
             count(*)::int as hires
      from public.agents a
      where coalesce(a.invited_by_manager_id, a.manager_id) is not null
        and date_trunc(p_period, a.created_at at time zone 'America/Phoenix')::date = v_bucket
      group by 1
    loop
      v_tier := public.recruiting_tier(r.hires, p_period);
      if v_tier is null then continue; end if;

      if exists (
        select 1 from public.plaque_awards p
        where p.agent_id = r.recruiter_id
          and p.milestone_date = v_bucket
          and starts_with(p.milestone_type, p_period || '_')
          and p.amount >= r.hires
      ) then continue; end if;

      insert into public.plaque_awards (agent_id, milestone_type, milestone_date, amount, badge_label)
      values (r.recruiter_id,
              p_period || '_' || (v_tier->>'key'),
              v_bucket,
              r.hires,
              v_tier->>'label')
      on conflict do nothing;

      if not found then continue; end if;
      v_new := v_new + 1;

      -- One event per destination; the destination is part of the key, or the second row collides with the first.
      insert into public.outbox_events
        (aggregate_type, aggregate_id, event_type, destination, payload, idempotency_key)
      select 'recruiting_milestone', r.recruiter_id, 'recruiting.milestone', d,
             jsonb_strip_nulls(jsonb_build_object(
               'agentId', r.recruiter_id,
               'agentName', coalesce((select display_name from public.agents where id = r.recruiter_id), 'An agent'),
               'badge', v_tier->>'label',
               'hires', r.hires,
               'period', p_period,
               'bucket', v_bucket,
               'when', case when v_bucket = v_current then null
                            when p_period = 'day' then 'on ' || to_char(v_bucket, 'FMMon FMDD')
                            else 'in ' || to_char(v_bucket, 'FMMonth') end,
               'openUrl', 'https://galaxyfinancial.org/dashboard/leaderboard')),
             format('recruiting.milestone:%s:%s:%s:%s:%s', r.recruiter_id, p_period, v_tier->>'key', v_bucket, d)
      from unnest(array['slack','discord']) d
      on conflict (idempotency_key) do nothing;
    end loop;
  end loop;

  return v_new;
end
$function$;

-- December day badges the old sweep missed or set too low. Award rows only: nothing is queued, so nothing is posted.
insert into public.plaque_awards (agent_id, milestone_type, milestone_date, amount, badge_label)
select h.recruiter_id, 'day_' || (t.tier->>'key'), h.day, h.hires, t.tier->>'label'
from (
  select coalesce(a.invited_by_manager_id, a.manager_id) as recruiter_id,
         (a.created_at at time zone 'America/Phoenix')::date as day,
         count(*)::int as hires
  from public.agents a
  where coalesce(a.invited_by_manager_id, a.manager_id) is not null
    and a.created_at >= timestamptz '2026-12-01 00:00-07'
    and a.created_at < timestamptz '2026-12-31 00:00-07'
  group by 1, 2
) h
cross join lateral (select public.recruiting_tier(h.hires, 'day') as tier) t
where t.tier is not null
  and not exists (
    select 1 from public.plaque_awards p
    where p.agent_id = h.recruiter_id
      and p.milestone_date = h.day
      and starts_with(p.milestone_type, 'day_')
      and p.amount >= h.hires
  )
on conflict do nothing;
