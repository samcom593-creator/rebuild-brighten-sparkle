-- 2026-12-19 new hires keep their free leads for their first 14 days.
--
-- Measured live 12-19: of 21 agents hired in the last 14 days none had a dialer login or a carrier contract yet,
-- and 14 carried production holds. The "no deal on 2 weekdays" rule took the leads of 6 of them on 12-11 (their
-- second and third day), the put-back restored them at 05:45 on 12-19, and the autopilot gate held the same hires
-- again at 13:10 the same day ("no production the prior day"). The gate's grace was 7 days from the agent row;
-- the 12-10 cohort was on day 9 and had not been able to write a policy yet. A hire penalised for not producing
-- before they could produce never reaches a starter pack or a morning refill.
--
-- Now one function answers "is this person still in their first 14 days?" and both rules read it, so they cannot
-- drift apart. The 14 days run from the later of the agent row and the verified hire date, and start again from
-- the day a contract lands when that came later (a hire contracted on day 20 gets 14 days with leads before the
-- production rule can hold them). Roster imports (origin 'import') are veterans and get no grace.
-- The gate's existing lift clause releases its own holds on anyone in grace; the update below does that once now
-- for holds already open, exactly as the next gate run would. Holds an owner set by hand are never touched.
-- Nothing here sends a message: lead_agent_holds has no triggers, and the starter pack and morning refills pick
-- these hires up at their own next scheduled run (their own one-email-per-agent dedupe applies).

create or replace function galaxy_operations.lead_new_hire_grace(p_day date)
returns table(user_id uuid, grace_ends date)
language sql
stable
security definer
set search_path to ''
as $$
  with starts as (
    select a.user_id,
           greatest((a.created_at at time zone 'America/Phoenix')::date,
                    coalesce(v.hire_day, (a.created_at at time zone 'America/Phoenix')::date)) as hired_day,
           case when a.contracted_at > a.created_at then (a.contracted_at at time zone 'America/Phoenix')::date end as contracted_day
      from public.agents a
      left join galaxy_operations.verified_agent_hire_dates v on v.agent_id = a.id
     where a.user_id is not null
       and a.status::text = 'active'
       and coalesce(a.origin, '') <> 'import'
       and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
       and a.created_at >= now() - interval '120 days'
  )
  select s.user_id, max(greatest(s.hired_day, coalesce(s.contracted_day, s.hired_day)) + 14) as grace_ends
    from starts s
   group by s.user_id
  having max(greatest(s.hired_day, coalesce(s.contracted_day, s.hired_day)) + 14) > p_day
$$;

revoke all on function galaxy_operations.lead_new_hire_grace(date) from public, anon, authenticated;

create or replace function galaxy_operations.fn_autopilot_production_gate(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_from timestamptz; v_held int := 0; v_lifted int := 0; v_list jsonb;
begin
  if coalesce(lower(btrim((select s.value from public.system_settings s where s.key='autopilot_production_gate_enabled'))),'true') <> 'true' then
    return jsonb_build_object('skipped','autopilot_production_gate_enabled is not true');
  end if;
  -- "day prior": Monday looks back over Fri-Sun, every other day looks back one day (Phoenix)
  v_from := ((v_today - case when extract(isodow from v_today)=1 then 3 else 1 end)::timestamp at time zone 'America/Phoenix');
  create temp table _gate on commit drop as
  select g.user_id, g.display_name,
    -- grace: first 7 days after hire, or through the first Monday on/after hire, whichever is later
    (v_today <= (g.created_at at time zone 'America/Phoenix')::date + ((8 - extract(isodow from (g.created_at at time zone 'America/Phoenix')::date)::int) % 7)
      or v_today <= (g.created_at at time zone 'America/Phoenix')::date + 7
      -- 2026-12-19: a new hire's first 14 days (from hire, or from contracting when that came later) are never held
      or g.user_id in (select n.user_id from galaxy_operations.lead_new_hire_grace(v_today) n)) as grace,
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

revoke all on function galaxy_operations.fn_autopilot_production_gate(boolean) from public, anon, authenticated;

create or replace function galaxy_operations.no_sale_sweep(p_dry boolean DEFAULT false)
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
         -- 2026-12-19: a new hire's first 14 days are never counted against them
         and g.user_id not in (select n.user_id from galaxy_operations.lead_new_hire_grace(v_today) n)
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

revoke all on function galaxy_operations.no_sale_sweep(boolean) from public, anon, authenticated;


-- Release the autopilot holds already open on hires inside their first 14 days (what the gate's next run does).
update public.lead_agent_holds h set lifted_at = now()
 where h.lifted_at is null
   and h.reason = 'autopilot: no production the prior day'
   and not galaxy_operations.lead_view_paused(h.user_id)
   and h.user_id in (select n.user_id from galaxy_operations.lead_new_hire_grace((now() at time zone 'America/Phoenix')::date) n);
