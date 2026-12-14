-- Keep the recipient picker and early drop checks aligned with the existing grant trigger.

CREATE OR REPLACE FUNCTION public.lead_assignable_agents(p_search text DEFAULT NULL::text, p_include_held boolean DEFAULT false)
 RETURNS TABLE(user_id uuid, agent_id uuid, display_name text, subagency text, is_live boolean, held_reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select * from (
    select distinct on (a.user_id)
      a.user_id, a.id as agent_id, a.display_name,
      public.fn_agent_subagency(a.id) as subagency,
      (a.onboarding_stage::text in ('live', 'in_field_training')
       or exists (select 1 from public.lead_bundle_grants g where g.user_id = a.user_id)) as is_live,
      case
        when galaxy_operations.fresh_lead_allocation_paused(a.user_id) then 'Lead use review' when galaxy_operations.lead_recipient_available(a.user_id) then null
        when a.status::text = 'terminated' then 'Terminated'
        when exists (select 1 from public.lead_agent_holds h
                     where h.user_id = a.user_id and h.lifted_at is null and h.departure_confirmed) then 'Marked as left'
        when a.status::text <> 'active' or coalesce(a.is_inactive, false) or coalesce(a.is_deactivated, false) then 'Inactive'
        when coalesce(a.canonical_agent_id, a.id) <> a.id then 'Merged profile'
        else 'Hiring record closed'
      end as held_reason
    from public.agents a
    where public.can_view_sold_calls()
      and a.user_id is not null
      and (a.user_id is distinct from auth.uid() or public.is_sam())
      and not public.fn_agent_is_roster_excluded(a.id)
      and (p_include_held or (
            galaxy_operations.lead_recipient_available(a.user_id)
            and a.status = 'active'
            and coalesce(a.is_deactivated, false) = false
            and coalesce(a.is_inactive, false) = false))
      and (nullif(btrim(p_search), '') is null
           or a.display_name ilike '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
    order by a.user_id, (a.canonical_agent_id is null) desc, a.created_at
  ) t
  order by (t.held_reason is not null), t.display_name
$function$;

CREATE OR REPLACE FUNCTION public.lead_pool_assign(p_source text, p_filters jsonb, p_limit integer, p_agent_user_id uuid, p_name text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
declare v_agent text; v_bundle uuid; v_n int; v_name text;
  v_proposed integer; v_reread boolean := false;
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
          jsonb_build_object('agent', v_agent, 'items', v_n, 'pool', p_source));
  return jsonb_build_object('bundle_id', v_bundle, 'items', v_n, 'agent', v_agent);
end $function$;

CREATE OR REPLACE FUNCTION public.lead_move_unworked(p_from uuid, p_to uuid, p_limit integer DEFAULT NULL::integer, p_pause boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_to text; v_from text; v_ids uuid[]; v_bundles uuid[]; v_bundle uuid; v_n int := 0;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can move leads.' using errcode = '42501';
  end if;
  if p_to = auth.uid() and not public.is_sam() then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  if p_from = p_to then raise exception 'Pick a different agent to move the leads to.' using errcode = '22023'; end if;
  select a.display_name into v_to from public.agents a
   where a.user_id = p_to and a.status = 'active'
     and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
     and not public.fn_agent_is_roster_excluded(a.id)
   order by (a.canonical_agent_id is null) desc, a.created_at limit 1;
  if v_to is null then raise exception 'Pick a live agent with a portal login.' using errcode = '22023'; end if;
  select coalesce((select a.display_name from public.agents a where a.user_id = p_from
                    order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'agent') into v_from;

  select array_agg(s.item_id), array_agg(distinct s.bundle_id) into v_ids, v_bundles
    from (select u.item_id, u.bundle_id from public.fn_lead_unworked_items(p_from) u where u.item_id not in (select item_id from public.policy_repost_blocked_items)
           limit greatest(1, least(coalesce(p_limit, 5000), 5000))) s;
  if v_ids is null then
    return jsonb_build_object('moved', 0, 'agent', v_to);
  end if;

  insert into public.lead_bundles (name, format, criteria, note, created_by)
  values (v_to || ' - ' || to_char(now() at time zone 'America/Phoenix', 'Mon DD') || ' (moved from ' || v_from || ')',
          'client_leads', jsonb_build_object('pool', 'moved', 'moved_from', p_from), null, auth.uid())
  returning id into v_bundle;

  -- free the phones first: live items are unique per phone
  update public.lead_bundle_items set removed_at = now() where id = any(v_ids) and removed_at is null;
  insert into public.lead_bundle_items
    (bundle_id, lead_id, source_kind, phone10, first_name, last_name, email, state, age,
     quality_tier, quality_reason, attempts, last_dialed_at, last_disposition, last_agent, status, attrs, status_note, status_at, status_by, callback_at, next_action)
  select v_bundle, i.lead_id, i.source_kind, i.phone10, i.first_name, i.last_name, i.email, i.state, i.age,
         i.quality_tier, i.quality_reason, i.attempts, i.last_dialed_at, i.last_disposition, i.last_agent, 'new',
         coalesce(i.attrs, '{}'::jsonb) || jsonb_build_object('moved_from', v_from, 'origin_item_id', coalesce(i.attrs->>'origin_item_id', i.id::text)),
         i.status_note, i.status_at, i.status_by, i.callback_at, i.next_action
    from public.lead_bundle_items i where i.id = any(v_ids)
  on conflict (phone10) where (removed_at is null) do nothing;
  get diagnostics v_n = row_count;

  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note) values (v_bundle, p_to, auth.uid(), 'moved from ' || v_from);
  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  values (v_bundle, p_to, auth.uid(), 'granted', jsonb_build_object('agent', v_to, 'items', v_n, 'pool', 'moved', 'moved_from', p_from));
  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  select x.bundle_id, p_from, auth.uid(), 'moved_out', jsonb_build_object('items', x.n, 'to', p_to)
    from (select u.bundle_id, count(*)::int as n from public.fn_lead_unworked_items_from(v_ids) u group by 1) x;
  update public.lead_bundles b set archived_at = now()
   where b.id = any(v_bundles) and b.archived_at is null
     and not exists (select 1 from public.lead_bundle_items i where i.bundle_id = b.id and i.removed_at is null);
  if p_pause then perform public.lead_hold_set(p_from, true, 'unworked leads moved to ' || v_to); end if;
  return jsonb_build_object('moved', v_n, 'agent', v_to, 'bundle_id', v_bundle, 'paused', p_pause);
end $function$;
