-- 2026-12-18: the Monday put-back for the "no deal on 2 weekdays" rule crashed on 12-14 and the nightly run
-- has crashed every night since. One agent from last week's list has since left (lead_recipient_available is
-- false), so giving their pack back raised "This agent is no longer eligible for new leads" and rolled back the
-- whole run: 19 agents told "off free leads until Monday" were still off on Friday, and nobody was taken off
-- this week because the removal step never ran.
--
-- Now each put-back runs on its own. An agent who has left is closed out: their leads stay in the pool and the
-- week's hold ends. An agent paused for a lead review has not left: the row stays open with a note and is tried
-- again each night, so the leads go back once the review is released (12-18 one agent on the list went on
-- review; treating "cannot take leads" as "left" would have closed him out). Any other failure is written on the
-- row and the run carries on.
-- A weekday an agent spent off free leads because last week's put-back came late (after noon Central that day)
-- does not count as a missed day.

alter table galaxy_operations.no_sale_removals add column if not exists restore_note text;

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
  v_closed jsonb := '[]'::jsonb;
  v_failed jsonb := '[]'::jsonb;
  v_waiting jsonb := '[]'::jsonb;
begin
  -- 1. a new week: put back last week's removals, each on its own
  for r in select * from galaxy_operations.no_sale_removals x
            where x.week_start < v_week and x.restored_at is null order by x.id loop
    if p_dry then
      v_restored := v_restored + 1;
      continue;
    end if;
    begin
      perform galaxy_operations.lead_removal_restore(r.run_id);
      update galaxy_operations.no_sale_removals set restored_at = now(), restore_note = null where id = r.id;
      v_restored := v_restored + 1;
    exception when others then
      if galaxy_operations.fresh_lead_allocation_paused(r.user_id) then
        -- on a lead review, not gone: stays open, tried again each night until the review is released
        update galaxy_operations.no_sale_removals
           set restore_note = 'on lead review; leads go back once the review is released'
         where id = r.id;
        v_waiting := v_waiting || jsonb_build_object('run', r.run_id);
      elsif not galaxy_operations.lead_recipient_available(r.user_id) then
        -- left since: the leads stay in the pool, the week's hold still ends
        update public.lead_agent_holds h set lifted_at = now()
         where h.user_id = r.user_id and h.lifted_at is null
           and h.reason = (select k.reason from galaxy_operations.lead_removal_runs k where k.id = r.run_id);
        update galaxy_operations.no_sale_removals
           set restored_at = now(), restore_note = 'left the agency; leads stay in the pool'
         where id = r.id;
        v_closed := v_closed || jsonb_build_object('run', r.run_id);
      else
        update galaxy_operations.no_sale_removals set restore_note = left(sqlerrm, 300) where id = r.id;
        v_failed := v_failed || jsonb_build_object('run', r.run_id, 'error', left(sqlerrm, 300));
      end if;
    end;
  end loop;

  select coalesce((select lower(btrim(s.value, ' "')) not in ('false', 'off') from public.system_settings s
                    where s.key = 'no_sale_two_weekdays_rule'), true) into v_on;
  if not v_on or extract(isodow from v_today) > 5 then
    return jsonb_build_object('restored', v_restored, 'closed_left_agency', v_closed, 'restore_failed', v_failed, 'waiting_on_review', v_waiting,
                              'removed', v_removed, 'skipped', case when v_on then 'weekend' else 'switched off' end);
  end if;

  -- a day counts once it is over (the night run is at 23:45 Central)
  v_last := case when v_now::time >= time '23:30' then v_today else v_today - 1 end;
  select coalesce(array_agg(d::date order by d), '{}') into v_days
    from generate_series(v_start, v_last, interval '1 day') d
   where extract(isodow from d) <= 5;
  if coalesce(array_length(v_days, 1), 0) < 2 then
    return jsonb_build_object('restored', v_restored, 'closed_left_agency', v_closed, 'restore_failed', v_failed, 'waiting_on_review', v_waiting,
                              'removed', v_removed, 'counted_days', to_jsonb(v_days), 'skipped', 'fewer than 2 weekdays counted yet');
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
                  where not exists (select 1 from sold s where s.agent_id = me.agent_id and s.posted_date = d)
                    -- a day spent off free leads because last week's put-back came late does not count
                    and not exists (select 1 from galaxy_operations.no_sale_removals x
                                     where x.user_id = me.user_id and x.week_start < v_week
                                       and coalesce(x.restored_at, now()) > ((d + time '12:00') at time zone 'America/Chicago'))
                  order by d) missed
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

  return jsonb_build_object('restored', v_restored, 'closed_left_agency', v_closed, 'restore_failed', v_failed, 'waiting_on_review', v_waiting,
                            'removed', v_removed, 'counted_days', to_jsonb(v_days));
end $$;

revoke all on function galaxy_operations.no_sale_sweep(boolean) from public, anon, authenticated;
