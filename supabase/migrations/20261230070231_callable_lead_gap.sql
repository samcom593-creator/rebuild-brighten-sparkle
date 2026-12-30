-- Count cards the seller can actually work. A full pack outside calling hours
-- needs a next opening time, not another automatic batch.
create or replace function galaxy_operations.lead_stock(p_user uuid,p_states text[],p_hours boolean)
returns table(stock int, callable int, opens_at timestamptz, stale int, live int)
language sql stable set search_path = '' as $$
  with cards as materialized (
    select i.id,i.status,i.phone10,i.attrs->>'replaced_phone10' prior_phone,
      upper(btrim(i.state)) st,i.callback_at,g.granted_at
    from public.lead_bundle_grants g
    join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
    join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null
    where g.user_id=p_user and g.revoked_at is null
  ), available as materialized (
    select c.st,count(*)::int n,
      count(*) filter(where c.status='new' and c.granted_at<now()-interval '3 days')::int old_n
    from cards c
    where c.st=any(p_states) and c.status in ('new','no_answer','callback','appointment')
      and (c.callback_at is null or c.callback_at<=now()) and c.phone10 ~ '^[0-9]{10}$'
      and not exists(select from public.lead_contact_dnc d where d.phone10 in (c.phone10,c.prior_phone))
      and not exists(select from galaxy_operations.my_leads_blocked_items x where x.item_id=c.id)
      and not exists(
        select from public.mat_lead_pool m where m.phone10=c.phone10 and (
          m.flags @> '{"true_dnc":true}' or
          (m.flags @> '{"current_client":true}' and not exists(
            select from galaxy_operations.my_leads_released_phones f where f.phone10=m.phone10)) or
          (m.flags @> '{"import_review_required":true}' and
            galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))))
    group by c.st
  )
  select coalesce(sum(a.n),0)::int,coalesce(sum(a.n) filter(where w.callable),0)::int,
    min(w.opens_at),coalesce(sum(a.old_n),0)::int,(select count(*)::int from cards)
  from available a left join lateral public.lead_calling_window(a.st,null) w on p_hours
$$;
revoke all on function galaxy_operations.lead_stock(uuid,text[],boolean) from public,anon,authenticated;

-- Keep explicit reviews in force. Check the live, in-state denominator only
-- for a seller the current metrics would pause.
CREATE OR REPLACE FUNCTION galaxy_operations.fresh_lead_allocation_paused(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select galaxy_operations.lead_under_review(p_user) or case when exists (
    select from galaxy_operations.lead_use_metrics m where m.user_id=p_user
      and m.calculated_at>now()-interval '1 hour' and m.stale_unworked>=25 and m.stale_unworked*5>=m.inventory*4
      and not galaxy_operations.lead_rule_exempt(p_user))
    then exists (
      select from public.agents a
      cross join lateral galaxy_operations.delivery_states(a.id) s
      cross join lateral galaxy_operations.lead_stock(p_user,s.states,false) l
      where a.user_id=p_user and coalesce(a.canonical_agent_id,a.id)=a.id
        and l.stale>=25 and l.stale*5>=l.stock*4)
    else false end
$function$;

-- Only system holds with objective evidence the original reason has ended.
create or replace function galaxy_operations.expired_lead_hold(h public.lead_agent_holds)
returns boolean language sql stable set search_path = '' as $$
  select h.id is not null and h.lifted_at is null and h.held_by is null and not coalesce(h.departure_confirmed,false)
    and not galaxy_operations.lead_view_paused(h.user_id) and not galaxy_operations.lead_under_review(h.user_id)
    and ((h.reason ~ '^No deal on [2-5] weekdays this week[.] Off free leads until Monday[.]$'
        and exists(select from public.system_settings where key='autopilot_production_gate_enabled' and value='false')
        and exists(select from galaxy_operations.no_sale_removals r
          join galaxy_operations.lead_removal_runs k on k.id=r.run_id
          where r.user_id=h.user_id and r.restored_at is null and k.reason=h.reason))
      or (h.reason='autopilot: no production the prior day'
        and exists(select from public.system_settings where key='autopilot_production_gate_enabled' and value='false'))
      or (h.reason='No recorded website lead work for 48 hours' and exists(
        select from public.agents a join public.deals d on d.agent_id=a.id
        where a.user_id=h.user_id and d.posted_at>h.held_at and d.posted_at<=now()
          and d.status::text<>'draft' and d.duplicate_of_deal_id is null)))
$$;
revoke all on function galaxy_operations.expired_lead_hold(public.lead_agent_holds) from public,anon,authenticated;

create table if not exists galaxy_operations.lead_refill_shortage (
  agent_id uuid primary key references public.agents(id),
  states text[] not null, checked_at timestamptz not null default now()
);
alter table galaxy_operations.lead_refill_shortage enable row level security;
revoke all on galaxy_operations.lead_refill_shortage from public,anon,authenticated;

-- Extracted from the live morning candidate query. Narrow to recent sign-ins
-- before resolving states. Unlicensed sellers can receive their normal pack
-- on recent activity. Their contracted writer remains responsible for issuance.
create or replace function galaxy_operations.lead_routing(p_recent boolean)
returns table(agent_id uuid,user_id uuid,full_name text,mode text,last_sign_in_at timestamptz,
  license_states text[],state_source text,stock int,live int,callable int,opens_at timestamptz,reason text)
language sql stable set search_path = '' set jit=off as $$
  with pop as materialized (
    select a.id,a.user_id,coalesce(a.account_mode,'agent') as mode,
      coalesce(nullif(btrim(a.display_name),''),nullif(btrim(pr.full_name),''),'there') as full_name,
      u.last_sign_in_at,a.license_status::text='licensed' licensed,
      galaxy_operations.lead_view_paused(a.user_id) paused
    from public.agents a left join auth.users u on u.id=a.user_id
    left join public.profiles pr on pr.id=a.profile_id
    where a.status::text='active' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and coalesce(a.canonical_agent_id,a.id)=a.id and coalesce(a.account_mode,'agent')<>'admin'
      and (a.user_id is null or not public.is_placeholder_agent(a.agent_code,a.user_id))
      and not public.fn_agent_is_roster_excluded(a.id)
      and a.id::text not like '431dff0d%' and coalesce(a.user_id::text,'') not like '75b17131%'
      and case when p_recent then u.last_sign_in_at>=now()-interval '7 days'
        and not public.fn_agent_is_suspended(a.id) and not public.fn_user_is_suspended(u.id)
        and not public.fn_user_login_blocked(u.id)
        and (exists(select from public.dialer_agent_logins ds where ds.user_id=u.id and ds.active)
          or (galaxy_operations.workspace_membership(u.id) is not null and not galaxy_operations.lead_view_paused(u.id)))
        else a.license_status::text='licensed' or
          (a.license_status::text='unlicensed' and u.last_sign_in_at>=now()-interval '7 days'
           and galaxy_operations.workspace_membership(u.id) is not null) end
  ), inventory as materialized (
    select p.*,s.states,s.source,l.stock,l.live,l.callable,l.opens_at
    from pop p left join lateral galaxy_operations.delivery_states(p.id) s on true
    cross join lateral galaxy_operations.lead_stock(p.user_id,s.states,p_recent) l
  )
  select x.id,x.user_id,x.full_name,x.mode,x.last_sign_in_at,x.states,x.source,
    x.stock,x.live,case when x.paused then 0 else x.callable end,x.opens_at,
    case
      when x.user_id is null then 'no_login'
      when x.paused then 'view_pause'
      when x.licensed is null then 'license'
      when galaxy_operations.lead_under_review(x.user_id) then 'lead_review'
      when galaxy_operations.fresh_lead_allocation_paused(x.user_id) then 'stale'
      when not galaxy_operations.lead_recipient_available(x.user_id) then 'departed'
      when public.fn_agent_is_suspended(x.id) or public.fn_user_is_suspended(x.user_id) then 'suspended'
      when public.fn_user_login_blocked(x.user_id) then 'login_banned'
      when public.fn_agent_interview_state(x.id) in ('upcoming','missed','never') then 'not_interviewed_yet'
      when coalesce(cardinality(x.states),0)=0 then 'license_state_unknown'
      when x.licensed and not public.fn_agent_can_write_business(x.id) then 'not_contracted_yet'
      when h.id is not null and galaxy_operations.expired_lead_hold(h) then 'expired'
      when h.id is not null then 'leads_paused'
      when x.stock>=20 then 'has_leads'
      when x.live>0 and exists(select from galaxy_operations.website_lead_inactivity w
        where w.user_id=x.user_id and w.reclaim_at<=now()) then 'inactive'
      when p_recent and exists(select from galaxy_operations.lead_refill_shortage f
        where f.agent_id=x.id and f.states=x.states and f.checked_at>now()-interval '1 hour') then 'empty'
      else 'ready' end
  from inventory x left join public.lead_agent_holds h on h.user_id=x.user_id and h.lifted_at is null
$$;
revoke all on function galaxy_operations.lead_routing(boolean) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.fn_morning_lead_candidates()
 RETURNS TABLE(agent_id uuid, user_id uuid, first_name text, full_name text, mode text, last_sign_in_at timestamp with time zone, license_states text[], state_source text, new_leads integer, live_leads integer, eligible boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select r.agent_id,r.user_id,coalesce(nullif(split_part(btrim(r.full_name),' ',1),''),'there'),
    r.full_name,r.mode,r.last_sign_in_at,r.license_states,r.state_source,r.stock,r.live,
    r.reason='ready',r.reason
  from galaxy_operations.lead_routing(false) r
$function$;
CREATE OR REPLACE FUNCTION public.fn_grant_morning_leads(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 10, p_only_agent uuid DEFAULT NULL::uuid)
 RETURNS TABLE(agent_id uuid, first_name text, license_states text[], leads_added integer, decision text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c record;
  v_skipped int;
  v_granted integer := 0;
  v_cap integer := greatest(0, least(coalesce(p_limit, 10), 100));
  v_need integer;
  v_bundle uuid;
  v_n integer;
  v_mix jsonb;
  v_book record;
  v_book_loaded boolean := false;
  v_recipe jsonb := public.fn_lead_blend_recipe();
  v_day text := to_char(now() at time zone 'America/Phoenix', 'Mon DD');
begin
  if not p_dry_run then
    -- one live run at a time: two concurrent runs must not hand the same agent two batches
    perform pg_advisory_xact_lock(hashtextextended('fn_grant_morning_leads', 7));
    update public.lead_agent_holds h set lifted_at=now()
      where h.lifted_at is null and galaxy_operations.expired_lead_hold(h)
        and exists(select from public.agents a join auth.users u on u.id=a.user_id
            where a.user_id=h.user_id and (p_only_agent is null or a.id=p_only_agent)
              and u.last_sign_in_at>=now()-interval '7 days' and a.status::text='active'
              and galaxy_operations.lead_recipient_available(a.user_id)
              and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id));
  end if;

  for c in
    select * from public.fn_morning_lead_candidates() k
     where p_only_agent is null or k.agent_id = p_only_agent
     order by k.eligible desc, (k.new_leads=0) desc, k.last_sign_in_at desc nulls last
  loop
    agent_id := c.agent_id;
    first_name := c.first_name;
    license_states := c.license_states;
    leads_added := 0;

    if not c.eligible then
      decision := 'skip';
      reason := c.reason;
      return next;
      continue;
    end if;
    if v_granted >= v_cap then
      decision := 'deferred_limit';
      reason := 'p_limit reached; eligible again on the next run';
      return next;
      continue;
    end if;

    v_need := greatest(1, 25 - c.new_leads);
    if p_dry_run then
      decision := 'would_grant';
      leads_added := v_need;
      reason := 'up to ' || v_need || ' leads in ' || array_to_string(c.license_states, ', ')
             || ' (states from ' || c.state_source || '), mixed across pools';
      v_granted := v_granted + 1;
      return next;
      continue;
    end if;

    if not v_book_loaded then
      select * into strict v_book from galaxy_operations.refill_book_protections();
      v_book_loaded := true;
    end if;

    insert into public.lead_bundles (name, format, criteria, note, created_by)
    values ('Morning leads · ' || c.first_name || ' · ' || v_day,
            'client_leads',
            jsonb_build_object('pool', 'morning_batch', 'morning_batch', true, 'agent_id', c.agent_id,
                               'states', to_jsonb(c.license_states), 'state_source', c.state_source,
                               'recipe', v_recipe, 'limit', v_need,
                               'granted_by', 'fn_grant_morning_leads'),
            null, null)
    returning id into v_bundle;

    if c.state_source='home_then_national' then
      v_n:=galaxy_operations.fill_standard_pack(v_bundle,c.user_id,v_need);
    else
    insert into public.lead_bundle_items
      (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
       quality_tier, quality_reason, status, attrs)
    select v_bundle, e.lead_id, e.source, e.phone10, e.first_name, e.last_name, e.email, e.state, e.age,
           e.tier, e.tags, 'new',
           coalesce(e.flags, '{}'::jsonb) || jsonb_build_object('lead_age_days', e.lead_age_days,
                                                                'under_9mo', e.under_9mo,
                                                                'pool', e.source,
                                                                'slice', e.slice,
                                                                'morning_batch', true)
      from galaxy_operations.refill_inventory(c.license_states, v_need, v_recipe, v_book.held, v_book.released, v_book.sold, v_book.book_snapshot) e
    on conflict (phone10) where (removed_at is null) do nothing;
    get diagnostics v_n = row_count;
    end if;

    -- Keep even one clean match. Try the rest of marketing if the normal
    -- blend runs short. The grant guard replaces any premium picks too.
    if v_n<v_need then
      v_n:=v_n+galaxy_operations.fill_standard_pack(v_bundle,c.user_id,v_need-v_n);
    end if;
    v_skipped:=0;
    if v_n>0 then
      insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
      values (v_bundle, c.user_id, null, 'morning leads (automatic)');
      select count(*)::int into v_n from public.lead_bundle_items i
        where i.bundle_id=v_bundle and i.removed_at is null;
      v_skipped:=(galaxy_operations.pack_receipt(v_bundle,c.user_id)->>'premium_skipped')::int;
    end if;
    if v_n=0 then
      update public.lead_bundles set archived_at=now() where id=v_bundle;
      insert into galaxy_operations.lead_refill_shortage(agent_id,states)
        values(c.agent_id,c.license_states)
        on conflict on constraint lead_refill_shortage_pkey
        do update set states=excluded.states,checked_at=now();
      decision := 'skip';
      reason := 'No clean matches in ' || array_to_string(c.license_states, ', ') || '. Premium skipped: ' || v_skipped;
      leads_added := 0;
      return next;
      continue;
    end if;
    update galaxy_operations.lead_refill_shortage f set checked_at='-infinity'::timestamptz where f.agent_id=c.agent_id;

    -- the realised mix, so the pack can be audited against the recipe
    select jsonb_object_agg(k, n) into v_mix
      from (select i.source_kind || ':' || coalesce(i.quality_tier, '?') as k, count(*)::int as n
              from public.lead_bundle_items i where i.bundle_id = v_bundle and i.removed_at is null group by 1) m;
    update public.lead_bundles set criteria = criteria || jsonb_build_object('blend', coalesce(v_mix, '{}'::jsonb))
     where id = v_bundle;

    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
    values (v_bundle, null, null, 'created',
            jsonb_build_object('items', v_n, 'morning_batch', true, 'states', to_jsonb(c.license_states), 'blend', v_mix)),
           (v_bundle, c.user_id, null, 'granted',
            jsonb_build_object('agent_id', c.agent_id, 'items', v_n, 'morning_batch', true));

    v_granted := v_granted + 1;
    decision := 'granted';
    leads_added := v_n;
    reason := v_n || ' leads in ' || array_to_string(c.license_states, ', ') || '; mix ' || coalesce(v_mix::text, '{}')
           || '; premium skipped ' || v_skipped || '; bundle ' || v_bundle::text;
    return next;
  end loop;
end;
$function$;

create or replace function public.owner_lead_gap()
returns table(agent_id uuid,agent_name text,callable int,stock int,opens_at timestamptz,
  reason text,action text,can_refill boolean,waiting boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (galaxy_operations.lead_owner_session() or coalesce(auth.role()='service_role',false)
      or current_setting('role')='service_role') then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  return query
    with gaps as materialized (
      select r.*,case when r.stock>=20 and r.reason<>'view_pause' then 'hours' else r.reason end why
      from galaxy_operations.lead_routing(true) r where r.callable<20
    )
    select g.agent_id,g.full_name,g.callable,g.stock,g.opens_at,
      case g.why
        when 'hours' then 'More leads open during calling hours.'
        when 'license' then 'License not verified.'
        when 'license_state_unknown' then 'No licensed states on file.'
        when 'not_contracted_yet' then 'No active contract on file.'
        when 'not_interviewed_yet' then 'Interview still open.'
        when 'view_pause' then 'My Leads is paused.'
        when 'leads_paused' then 'New leads are paused.'
        when 'expired' then 'The automatic hold has ended.'
        when 'lead_review' then 'Lead access is under review.'
        when 'stale' then 'Older leads are waiting for calls.'
        when 'inactive' then 'Website lead work paused for inactivity.'
        when 'empty' then 'No free matches in '||array_to_string(g.license_states,', ')||' at the last refill.'
        when 'ready' then case when g.live>g.stock then 'Too few open leads in the available states.'
          when g.live=0 then 'No active pack.' else 'Pack running low.' end
        else 'Account needs review.' end,
      case g.why
        when 'hours' then 'Wait for the next calling window.'
        when 'license' then 'Verify the license and states.'
        when 'license_state_unknown' then 'Confirm licensed states.'
        when 'not_contracted_yet' then 'Verify the carrier contract.'
        when 'not_interviewed_yet' then 'Confirm the interview outcome.'
        when 'lead_review' then 'Decide whether to clear the review.'
        when 'stale' then 'Review the uncalled leads first.'
        when 'empty' then 'Add inventory in those states or retry after the next drop.'
        when 'expired' then 'Lift hold and refill'
        when 'ready' then case when g.state_source='home_then_national' then 'Refill nationwide' else 'Refill in their states' end
        when 'departed' then 'Verify active membership.'
        else 'Decide whether to resume access.' end,
      g.why in ('ready','expired'),g.why='hours'
    from gaps g order by (g.why in ('ready','expired')) desc,g.callable,g.stock,g.full_name,g.agent_id;
end $$;
revoke all on function public.owner_lead_gap() from public,anon;
grant execute on function public.owner_lead_gap() to authenticated,service_role;

-- Keep service access read-only. Recompute eligibility after the morning lock
-- so an old screen or a second tap cannot duplicate a pack or clear a manual hold.
create or replace function public.owner_refill_lead_gap(p_agent uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not galaxy_operations.lead_owner_session() then
    raise exception 'Owner access required.' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fn_grant_morning_leads',7));
  if not exists(select from public.owner_lead_gap() g where g.agent_id=p_agent and g.can_refill) then
    raise exception 'Lead availability changed. Refresh the list.' using errcode='22023';
  end if;
  select m.leads_added into n from public.fn_grant_morning_leads(false,1,p_agent) m;
  return coalesce(n,0);
end $$;
revoke all on function public.owner_refill_lead_gap(uuid) from public,anon,service_role;
grant execute on function public.owner_refill_lead_gap(uuid) to authenticated;

CREATE OR REPLACE FUNCTION galaxy_operations.no_sale_sweep(p_dry boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_now timestamp := now() at time zone 'America/Phoenix';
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
  -- Never reimpose a production hold while the owner has that gate off.
  -- Keep the existing restore leg above so earlier removals can still return.
  if exists(select from public.system_settings where key='autopilot_production_gate_enabled' and value='false') then
    v_on:=false;
  end if;
  if not v_on or extract(isodow from v_today) > 5 then
    return jsonb_build_object('restored', v_restored, 'closed_left_agency', v_closed, 'restore_failed', v_failed, 'waiting_on_review', v_waiting,
                              'removed', v_removed, 'skipped', case when v_on then 'weekend' else 'switched off' end);
  end if;

  -- a day counts once it is over (use the Phoenix business date)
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
                                       and coalesce(x.restored_at, now()) > ((d + time '12:00') at time zone 'America/Phoenix'))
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
