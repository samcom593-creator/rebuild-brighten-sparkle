-- Lead drops: keep finished leads out, and take back only what a drop is short.
--
-- #534 freed 539 leads from revoked packs whatever their status. The pool only holds
-- do-not-call, so people marked sold, bad number or not interested could go out again
-- as new leads: 43 of the 47 policyholders shown ready on 12-23 were finished.
-- It also took back the full drop size from agents' packs even when free leads covered it.
--
-- 1. release_dead_pack_items and pos_reclaimable_items skip finished leads.
-- 2. lead_pool_assign counts the free policyholders first and takes back the shortfall.
-- 3. One-time: finished leads freed by the #534 cleanup go back on hold, as before it.

CREATE OR REPLACE FUNCTION galaxy_operations.release_dead_pack_items(p_bundle uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n integer := 0;
begin
  with dead as (
    select b.id from public.lead_bundles b
    where (p_bundle is null or b.id = p_bundle)
      and exists (select 1 from public.lead_bundle_grants g where g.bundle_id = b.id)
      and not exists (select 1 from public.lead_bundle_grants g where g.bundle_id = b.id and g.revoked_at is null)
  ), freed as (
    update public.lead_bundle_items i set removed_at = now()
    from dead d where i.bundle_id = d.id and i.removed_at is null
      and i.status not in ('sold','bad_number','not_interested','do_not_call')
    returning i.bundle_id
  ), logged as (
    insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
    select f.bundle_id,
           (select g.user_id from public.lead_bundle_grants g where g.bundle_id = f.bundle_id order by g.revoked_at desc nulls last limit 1),
           auth.uid(), 'pulled_back',
           jsonb_build_object('items', count(*), 'reason', 'pack revoked; leads back in the pool')
    from freed f group by f.bundle_id
    returning 1
  )
  select count(*) into v_n from freed;
  return v_n;
end $function$;

CREATE OR REPLACE FUNCTION galaxy_operations.pos_reclaimable_items(p_source text, p_filters jsonb, p_recipient uuid DEFAULT NULL::uuid)
 RETURNS TABLE(item_id uuid, bundle_id uuid, phone10 text, tier text, bundle_created timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with cand as materialized (
    select m.phone10, m.tier from public.lead_pool_candidates_for_phones(p_source, p_filters, galaxy_operations.pos_drop_phones()) m
    where p_source = 'marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory', false)
      and coalesce((m.flags->>'in_bundle')::boolean, false)
      and not coalesce((m.flags->>'true_dnc')::boolean, false)
      and not coalesce((m.flags->>'current_client')::boolean, false)
      and not coalesce((m.flags->>'already_sold')::boolean, false)
      and not coalesce((m.flags->>'import_review_required')::boolean, false)
  )
  select i.id, i.bundle_id, i.phone10, cand.tier, b.created_at
  from public.lead_bundle_items i
  join public.lead_bundles b on b.id = i.bundle_id
  join cand on cand.phone10 = i.phone10
  where i.removed_at is null
    and i.status not in ('sold','bad_number','not_interested','do_not_call')
    and exists (select 1 from public.lead_bundle_grants g where g.bundle_id = i.bundle_id)
    and not exists (select 1 from public.lead_bundle_grants g
                    where g.bundle_id = i.bundle_id and g.revoked_at is null
                      and (g.user_id = p_recipient
                           or exists (select 1 from public.user_roles r where r.user_id = g.user_id and r.role = 'admin')))
    and (
      not exists (select 1 from public.lead_bundle_grants g where g.bundle_id = i.bundle_id and g.revoked_at is null)
      or (b.created_at < now() - interval '3 days'
          and i.status = 'new' and i.status_at is null and i.callback_at is null
          and coalesce(i.attempts, 0) = 0 and i.last_dialed_at is null
          and not exists (select 1 from public.lead_bundle_events e where e.item_id = i.id and e.action = 'dial_tap'))
    );
$function$;

CREATE OR REPLACE FUNCTION public.lead_pool_assign(p_source text, p_filters jsonb, p_limit integer, p_agent_user_id uuid, p_name text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
declare v_agent text; v_bundle uuid; v_n int; v_name text;
  v_proposed integer; v_reread boolean := false; v_reclaimed integer := 0; v_ready integer := 0;
  is_pos boolean := p_source='marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory',false);
  v_sort text := coalesce(p_filters->>'sort', 'tier');
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can drop leads into a portal.' using errcode = '42501';
  end if;
  if p_agent_user_id = auth.uid() and not public.is_sam() then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception 'A pack holds 1 to 5,000 leads.' using errcode = '22023';
  end if;
  if p_source not in ('marketing','dialer','rewrite','winback') then raise exception 'Unknown lead pool.' using errcode = '22023'; end if;
  select a.display_name into v_agent from public.agents a
  where a.user_id = p_agent_user_id and a.status = 'active' and galaxy_operations.lead_recipient_available(p_agent_user_id)
    and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
    and not public.fn_agent_is_roster_excluded(a.id)
  order by (a.canonical_agent_id is null) desc, a.created_at limit 1;
  if v_agent is null then raise exception 'Pick a live agent with a portal login.' using errcode = '22023'; end if;

  -- Policyholders are a small book. One left untouched in a pack for 3 days, or sitting
  -- in a pack nobody can open, goes to the agent who will call it now.
  -- Free leads go first: take back only what the drop is short.
  if is_pos then
    select count(distinct m.phone10) into v_ready
    from public.lead_pool_candidates_for_phones(p_source, p_filters, galaxy_operations.pos_drop_phones()) m
    where not (m.flags->>'blocked')::boolean;
  end if;
  if is_pos and v_ready < p_limit then
    with stale as (
      select r.item_id from galaxy_operations.pos_reclaimable_items(p_source, p_filters, p_agent_user_id) r
      order by r.bundle_created limit p_limit - v_ready
    ), freed as (
      update public.lead_bundle_items x set removed_at = now()
      from stale s where x.id = s.item_id and x.removed_at is null
      returning x.bundle_id
    ), logged as (
      insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
      select f.bundle_id,
             (select g.user_id from public.lead_bundle_grants g where g.bundle_id = f.bundle_id order by g.revoked_at desc nulls first, g.granted_at desc limit 1),
             auth.uid(), 'pulled_back',
             jsonb_build_object('items', count(*), 'reason', 'untouched policyholders given to ' || v_agent)
      from freed f group by f.bundle_id
      returning 1
    )
    select count(*) into v_reclaimed from freed;
    if v_reclaimed > 0 then
      perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0));
      perform galaxy_operations.refresh_lead_pool_hold_snapshot();
      perform pg_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0));
      perform galaxy_operations.refresh_my_leads_book_snapshot();
      v_reread := true;
    end if;
  end if;

  v_name := coalesce(nullif(btrim(p_name), ''),
    v_agent || ' - ' || to_char(now() at time zone 'America/Phoenix', 'Mon DD') || ' (' || p_source || ')');
  insert into public.lead_bundles (name, format, criteria, note, created_by)
  values (v_name, 'client_leads',
          coalesce(p_filters, '{}'::jsonb) || jsonb_build_object('pool', p_source, 'limit', p_limit),
          nullif(btrim(p_note), ''), auth.uid())
  returning id into v_bundle;

  for v_collision_attempt in 1..3 loop begin
    with proposed as materialized (
  select v_bundle, e.lead_id, p_source, e.phone10, e.first_name, e.last_name, e.email, e.state, e.age,
         e.tier, e.tags, 'new',
         e.flags || jsonb_build_object('lead_age_days', e.lead_age_days, 'under_9mo', e.under_9mo, 'pool', p_source),
         coalesce((e.flags->>'times_called')::integer,0), public.lead_context_time(e.flags->>'last_touched_at'),
         e.flags->>'last_outcome', e.flags->>'last_caller', public.lead_context_time(e.flags->>'callback_at'), e.flags->>'next_action'
  from (
    -- One row per phone: the unique index is phone-grain, so the selection must
    -- be too. rank 1 = the best row for that phone under the caller's sort.
    select q.*, row_number() over (
      partition by q.phone10
      order by
        case when v_sort = 'chargeback' then (case when q.under_9mo then 0 else 1 end) end asc nulls last,
        case when v_sort = 'oldest' then q.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,q.phone10) end asc nulls last,
        array_position(array['S','pos','A','B','F','C','D'], q.tier), q.lead_age_days asc
    ) as rn
    from (
      select m.* from public.lead_pool_candidates_for_phones(p_source,p_filters,
        case when is_pos then galaxy_operations.pos_drop_phones() else array[]::text[] end) m
      where is_pos and not (m.flags->>'blocked')::boolean
      union all
      select picked.* from (
      with selected_phones as materialized (
        select r.phone10 from (
          select c.phone10,c.tier,c.lead_age_days,c.under_9mo,
            row_number() over (partition by c.phone10 order by
              case when v_sort = 'chargeback' then (case when c.under_9mo then 0 else 1 end) end asc nulls last,
              case when v_sort = 'oldest' then c.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,c.phone10) end asc nulls last,
              array_position(array['S','pos','A','B','F','C','D'],c.tier),c.lead_age_days asc) as rn
          from public.lead_pool_preview_candidates(p_source,p_filters) c
          where not (c.true_dnc or c.current_client or c.needs_review or c.already_sold or c.in_bundle)
        ) r where r.rn=1 order by
          case when v_sort = 'chargeback' then (case when r.under_9mo then 0 else 1 end) end asc nulls last,
          case when v_sort = 'oldest' then r.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,r.phone10) end asc nulls last,
          array_position(array['S','pos','A','B','F','C','D'],r.tier),r.lead_age_days asc
        limit least(p_limit * 2 + 100, 10100)
      )
      select m.* from public.lead_pool_candidates_for_phones(
        p_source,p_filters,array(select phone10 from selected_phones)) m
      where not (m.flags->>'blocked')::boolean
      ) picked where not is_pos
    ) q
  ) e
  where e.rn = 1
  order by
    case when v_sort = 'chargeback' then (case when e.under_9mo then 0 else 1 end) end asc nulls last,
    case when v_sort = 'oldest' then e.lead_age_days end desc, case when v_sort='departed' then public.pos_departed_priority(p_source,e.phone10) end asc nulls last,
    array_position(array['S','pos','A','B','F','C','D'], e.tier), e.lead_age_days asc
  limit p_limit
    ), written as (
  insert into public.lead_bundle_items
    (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
     quality_tier, quality_reason, status, attrs, attempts, last_dialed_at, last_disposition, last_agent, callback_at, next_action)
    select * from proposed
  on conflict (phone10) where (removed_at is null) do nothing
    returning 1
    )
    select (select count(*) from written), (select count(*) from proposed)
      into v_n, v_proposed;
    exception when check_violation then
      -- The insert guard met a hold newer than the snapshot. Read the live book once and select again.
      if v_reread or v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then raise; end if;
      v_reread := true;
      perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0));
      perform galaxy_operations.refresh_lead_pool_hold_snapshot();
      perform pg_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0));
      perform galaxy_operations.refresh_my_leads_book_snapshot();
      continue;
    end;
    exit when v_n>0 or v_proposed=0;
    if v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then
      raise exception 'Another drop claimed these leads. Try the drop again.' using errcode='40001';
    end if;
  end loop;
  if v_n = 0 then raise exception 'No assignable leads remain for these filters. Refresh the preview.' using errcode = '22023'; end if;

  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
  values (v_bundle, p_agent_user_id, auth.uid(), nullif(btrim(p_note), ''));
  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  values (v_bundle, p_agent_user_id, auth.uid(), 'granted',
          jsonb_build_object('agent', v_agent, 'items', v_n, 'pool', p_source, 'reclaimed', v_reclaimed));
  return jsonb_build_object('bundle_id', v_bundle, 'items', v_n, 'agent', v_agent, 'reclaimed', v_reclaimed);
end $function$;

-- The #534 cleanup stamped every row it freed with one transaction time. People the
-- table's guards already hold (do-not-call, protected client) need no pack hold. If a
-- guard still refuses a batch, halve it until only the refused people are left out.
do $repair$
declare v_ids uuid[]; v_lo integer[]; v_hi integer[]; lo integer; hi integer; mid integer;
begin
  select array_agg(i.id) into v_ids from public.lead_bundle_items i
  where i.removed_at >= '2026-12-23 21:55:40.3+00' and i.removed_at < '2026-12-23 21:55:40.4+00'
    and i.status in ('sold','bad_number','not_interested','do_not_call')
    and not exists (select 1 from public.lead_bundle_items h where h.phone10 = i.phone10 and h.removed_at is null)
    and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = i.phone10 or d.phone10 = i.attrs->>'replaced_phone10')
    and i.phone10 not in (select h.phone10 from public.policy_repost_holds h where h.phone10 is not null);
  if v_ids is null then return; end if;
  v_lo := array[1]; v_hi := array[cardinality(v_ids)];
  while cardinality(v_lo) > 0 loop
    lo := v_lo[cardinality(v_lo)]; hi := v_hi[cardinality(v_hi)];
    v_lo := trim_array(v_lo, 1); v_hi := trim_array(v_hi, 1);
    begin
      update public.lead_bundle_items set removed_at = null where id = any(v_ids[lo:hi]);
    exception when check_violation then
      if hi > lo then
        mid := (lo + hi) / 2;
        v_lo := v_lo || array[lo, mid + 1]; v_hi := v_hi || array[mid, hi];
      end if;
    end;
  end loop;
end $repair$;
select galaxy_operations.refresh_lead_pool_hold_snapshot();
