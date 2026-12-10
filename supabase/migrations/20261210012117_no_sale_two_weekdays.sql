-- Sam, 2026-12-09: "2 days without selling a deal, you'll be automatically removed from free leads for the week.
-- That's only counting from Monday through Friday, with 1 deal daily being the expectation."
-- Every weeknight 23:45 Central: anyone holding free leads (not Sam) with 2+ weekdays this week and no posted deal
-- loses their free leads through the same removal the 200-lead rule uses (kind 'rule', shows on Lead Manager).
-- Monday 00:10 Central: last week's removals are put back (lead_removal_restore also lifts the hold).
-- Counting starts Wednesday 2026-12-09, the day the rule was announced.

create table if not exists galaxy_operations.no_sale_removals (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  week_start date not null,
  missed_days date[] not null,
  run_id bigint not null references galaxy_operations.lead_removal_runs(id),
  removed_at timestamptz not null default now(),
  restored_at timestamptz,
  unique (user_id, week_start)
);
alter table galaxy_operations.no_sale_removals enable row level security;

insert into public.system_settings (key, value)
select 'no_sale_two_weekdays_rule', 'true'
where not exists (select 1 from public.system_settings where key = 'no_sale_two_weekdays_rule');

create or replace function galaxy_operations.no_sale_sweep(p_dry boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_now timestamp := now() at time zone 'America/Chicago';
  v_today date := v_now::date;
  v_week date := date_trunc('week', v_now)::date;
  v_start date := greatest(date_trunc('week', v_now)::date, date '2026-12-09');
  v_last date;
  v_days date[];
  v_on boolean;
  r record;
  v_res jsonb;
  v_removed jsonb := '[]'::jsonb;
  v_restored int := 0;
begin
  -- 1. a new week: put back last week's removals
  for r in select * from galaxy_operations.no_sale_removals x where x.week_start < v_week and x.restored_at is null loop
    if not p_dry then
      perform galaxy_operations.lead_removal_restore(r.run_id);
      update galaxy_operations.no_sale_removals set restored_at = now() where id = r.id;
    end if;
    v_restored := v_restored + 1;
  end loop;

  select coalesce((select lower(btrim(s.value, ' "')) not in ('false', 'off') from public.system_settings s
                    where s.key = 'no_sale_two_weekdays_rule'), true) into v_on;
  if not v_on or extract(isodow from v_today) > 5 then
    return jsonb_build_object('restored', v_restored, 'removed', v_removed, 'skipped', case when v_on then 'weekend' else 'switched off' end);
  end if;

  -- a day counts once it is over (the night run is at 23:45 Central)
  v_last := case when v_now::time >= time '23:30' then v_today else v_today - 1 end;
  select coalesce(array_agg(d::date order by d), '{}') into v_days
    from generate_series(v_start, v_last, interval '1 day') d
   where extract(isodow from d) <= 5;
  if coalesce(array_length(v_days, 1), 0) < 2 then
    return jsonb_build_object('restored', v_restored, 'removed', v_removed, 'counted_days', to_jsonb(v_days), 'skipped', 'fewer than 2 weekdays counted yet');
  end if;

  for r in
    with holders as (
      select distinct g.user_id from public.lead_bundle_grants g
       where g.revoked_at is null
         and g.user_id <> '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid
         and not exists (select 1 from galaxy_operations.no_sale_removals x where x.user_id = g.user_id and x.week_start = v_week)
    ), me as (
      select h.user_id, a.id agent_id, a.display_name from holders h join public.agents a on a.user_id = h.user_id
    ), sold as (
      select distinct coalesce(m.canonical_agent_id, p.agent_id) agent_id, p.posted_date
        from public.v_production_canonical p left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
       where p.posted_date = any (v_days) and p.origin is distinct from 'external_daily_gap'
    )
    select me.user_id, me.display_name,
           array(select d from unnest(v_days) d
                  where not exists (select 1 from sold s where s.agent_id = me.agent_id and s.posted_date = d) order by d) missed
      from me
  loop
    continue when coalesce(array_length(r.missed, 1), 0) < 2;
    if p_dry then
      v_res := jsonb_build_object('dry', true);
    else
      v_res := galaxy_operations.lead_remove_all_as(r.user_id,
        format('No deal on %s weekdays this week. Off free leads until Monday.', array_length(r.missed, 1)), null, 'rule');
      insert into galaxy_operations.no_sale_removals (user_id, week_start, missed_days, run_id)
      values (r.user_id, v_week, r.missed, (v_res->>'removal_run')::bigint);
    end if;
    v_removed := v_removed || jsonb_build_object('name', r.display_name, 'missed', to_jsonb(r.missed), 'result', v_res);
  end loop;

  return jsonb_build_object('restored', v_restored, 'removed', v_removed, 'counted_days', to_jsonb(v_days));
end $$;

revoke all on function galaxy_operations.no_sale_sweep(boolean) from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('galaxy-no-sale-sweep', 'galaxy-no-sale-monday');
  perform cron.schedule('galaxy-no-sale-sweep', '45 5 * * *', 'select galaxy_operations.no_sale_sweep()');   -- 23:45 CST
  perform cron.schedule('galaxy-no-sale-monday', '10 6 * * 1', 'select galaxy_operations.no_sale_sweep()'); -- 00:10 CST Monday
end $$;
