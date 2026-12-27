-- Christmas 2026 is a Friday. As written, an agent with one missed weekday that week would lose every lead at
-- 11:45 PM Central on Christmas Day, and Saturday's automatic leads would be held for everyone with no Christmas sale.
-- Thanksgiving, Christmas and New Year's Day no longer count as a missed day. A sale on one still counts for the agent.
-- Both functions below are the live copies of 2026-12-24 with only that change.
-- The 48-hour inactivity rule had the same gap: every agent who last worked their website leads on Dec 23 would
-- lose them during Christmas Day. The clock now stands still on those three days (view at the end).

CREATE OR REPLACE FUNCTION public.agency_day_off(p_day date)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select to_char(p_day, 'MMDD') in ('0101', '1225')
      or (extract(month from p_day) = 11 and extract(isodow from p_day) = 4 and extract(day from p_day) between 22 and 28)
$function$;
revoke all on function public.agency_day_off(date) from public, anon, authenticated;
grant execute on function public.agency_day_off(date) to service_role;

CREATE OR REPLACE FUNCTION galaxy_operations.no_sale_sweep(p_dry boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
   where extract(isodow from d) <= 5
     and not public.agency_day_off(d::date);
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
end $function$;

CREATE OR REPLACE FUNCTION galaxy_operations.fn_autopilot_production_gate(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_first date; v_from timestamptz; v_held int := 0; v_lifted int := 0; v_list jsonb;
begin
  if coalesce(lower(btrim((select s.value from public.system_settings s where s.key='autopilot_production_gate_enabled'))),'true') <> 'true' then
    return jsonb_build_object('skipped','autopilot_production_gate_enabled is not true');
  end if;
  -- "day prior": Monday looks back over Fri-Sun, every other day looks back one day (Phoenix)
  v_first := v_today - case when extract(isodow from v_today)=1 then 3 else 1 end;
  -- a day off is never the day that decides: look back to the last working day (over a weekend too)
  while public.agency_day_off(v_first) loop
    v_first := v_first - case when extract(isodow from v_first)=1 then 3 else 1 end;
  end loop;
  v_from := (v_first::timestamp at time zone 'America/Phoenix');
  create temp table _gate on commit drop as
  select g.user_id, g.display_name,
    -- grace: first 7 days after hire, or through the first Monday on/after hire, whichever is later
    (v_today <= (g.created_at at time zone 'America/Phoenix')::date + ((8 - extract(isodow from (g.created_at at time zone 'America/Phoenix')::date)::int) % 7)
      or v_today <= (g.created_at at time zone 'America/Phoenix')::date + 7) as grace,
    exists (select 1 from public.deals d left join public.deal_comp_splits s on s.deal_id=d.id
            where (d.agent_id in (select a2.id from public.agents a2 where a2.user_id=g.user_id) or s.partner_agent_id in (select a2.id from public.agents a2 where a2.user_id=g.user_id))
              -- 2026-12-08: a deal posted today counts too, so a sale puts an agent back on the same day
              and d.posted_at >= v_from
              and d.duplicate_of_deal_id is null and d.status::text <> 'draft') as produced
  from public.agents g
  where g.user_id is not null and g.canonical_agent_id is null and g.status::text='active';
  select jsonb_agg(display_name order by display_name) into v_list from _gate where not grace and not produced;
  if not p_dry_run then
    update public.lead_agent_holds h set lifted_at=now()
     where h.lifted_at is null
       -- never bring back someone the owner paused by hand (lead_view_pauses)
       and not galaxy_operations.lead_view_paused(h.user_id)
       and ((h.reason='autopilot: no production the prior day'
             and h.user_id in (select user_id from _gate where grace or produced))
         -- 2026-12-08: a producer who sells off other leads was losing automatic leads for good to the
         -- 48-hour inactivity hold (Jontay Taylor: 23 deals in 7 days, zero leads). Producers come back on.
         or (h.reason='No recorded website lead work for 48 hours'
             and h.user_id in (select user_id from _gate where produced)));
    get diagnostics v_lifted = row_count;
    insert into public.lead_agent_holds(user_id, held_at, reason)
    select distinct x.user_id, now(), 'autopilot: no production the prior day' from _gate x
    where not x.grace and not x.produced
      and not exists (select 1 from public.lead_agent_holds h where h.user_id=x.user_id and h.lifted_at is null);
    get diagnostics v_held = row_count;
  end if;
  return jsonb_build_object('today',v_today,'window_from',v_from,'paused_new',v_held,'released',v_lifted,
    'eligible',(select count(*) from _gate where grace or produced),'would_pause',coalesce(jsonb_array_length(v_list),0),'names',v_list);
end $function$;

-- Live copy of 2026-12-24. Only the reclaim_at arithmetic changed: a day off inside the 48 hours adds the part of
-- that day (Central, like the sweep above) that fell after the clock started.
create or replace view galaxy_operations.website_lead_inactivity as
with open_work as (
  select g.user_id, min(g.granted_at) as first_assignment
  from public.lead_bundle_grants g
  join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
  where g.revoked_at is null and exists (
    select 1 from public.lead_bundle_items i
    where i.bundle_id = b.id and i.removed_at is null
      and i.status <> all (array['sold','do_not_call','bad_number','not_interested']))
  group by g.user_id
), evidence as (
  select e.actor as user_id, e.bundle_id, e.at
  from public.lead_bundle_events e
  where e.actor = e.user_id and e.item_id is not null and (
    e.action = any (array['dial_tap','to_pipeline'])
    or e.action = 'status' and nullif(e.detail ->> 'status', '') <> 'new'
    or e.action = 'followup' and coalesce(e.detail ->> 'callback_at', nullif(trim(both from e.detail ->> 'next_action'), '')) is not null)
  union all
  select r.user_id, r.bundle_id, r.created_at from public.lead_item_recordings r
  union all
  select i.status_by, i.bundle_id, i.status_at from public.lead_bundle_items i
  where i.status_by is not null and i.status_at is not null and i.status <> 'new'
), worked as (
  select e.user_id, max(e.at) as last_worked_at
  from evidence e
  where exists (
    select 1 from public.lead_bundle_grants g
    where g.user_id = e.user_id and g.bundle_id = e.bundle_id and e.at >= g.granted_at
      and (g.revoked_at is null or e.at < g.revoked_at))
  group by e.user_id
), resumed as (
  select h.user_id, max(h.lifted_at) as last_resumed
  from public.lead_agent_holds h where h.lifted_at is not null
  group by h.user_id
), clock as (
  select o.user_id, w.last_worked_at, greatest(o.first_assignment, w.last_worked_at, r.last_resumed) as started
  from open_work o left join worked w using (user_id) left join resumed r using (user_id)
)
select c.user_id, c.last_worked_at,
  c.started + interval '48 hours' + coalesce((
    select sum(((d.day + 1)::timestamp at time zone 'America/Chicago')
               - greatest(c.started, d.day::timestamp at time zone 'America/Chicago'))
    from (select (c.started at time zone 'America/Chicago')::date + n as day from generate_series(0, 2) n) d
    where public.agency_day_off(d.day)
      and d.day::timestamp at time zone 'America/Chicago' < c.started + interval '48 hours'
  ), interval '0') as reclaim_at
from clock c;
