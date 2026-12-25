-- Lead council, 2026-12-23 (Sam: "filters for highest premiums", "referral generation").
-- 1. Policyholder handouts can go highest monthly premium first (filters.sort = 'premium').
--    The function below is the live definition with three added ORDER BY terms (the 3-day take-back
--    and the two pick orders); nothing else changes. Rehearsed on production in a rolled-back block:
--    a premium drop of 6 handed out $380.87 .. $305.59 a month; the same drop without it, $36 .. $106.
-- 2. deal_add_referrals: names a client gives right after a sale become clients in that agent's pipeline.
--    Never a cold lead: do-not-call numbers and numbers already in the agent's pipeline are skipped.
-- Safe to run again.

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
      left join public.lead_bundle_items held on held.id = r.item_id
      order by case when v_sort = 'premium' and (held.attrs->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (held.attrs->>'policy_monthly_premium')::numeric end desc nulls last,
               r.bundle_created limit p_limit - v_ready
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
        case when v_sort = 'premium' and (q.flags->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (q.flags->>'policy_monthly_premium')::numeric end desc nulls last,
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
    case when v_sort = 'premium' and (e.flags->>'policy_monthly_premium') ~ '^[0-9]+(\.[0-9]+)?$' then (e.flags->>'policy_monthly_premium')::numeric end desc nulls last,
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

create or replace function public.deal_add_referrals(p_deal_id uuid, p_people jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  d record;
  person jsonb;
  v_first text;
  v_phone text;
  v_from text;
  v_added integer := 0;
  v_skipped integer := 0;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if jsonb_typeof(p_people) is distinct from 'array' then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  select dl.id, dl.agent_id, nullif(btrim(dl.client_first_name), '') as first_name, nullif(btrim(dl.client_last_name), '') as last_name,
         right(regexp_replace(coalesce(dl.client_phone, ''), '[^0-9]', '', 'g'), 10) as client_phone
    into d
    from public.deals dl
    join public.agents a on a.id = dl.agent_id
   where dl.id = p_deal_id and dl.duplicate_of_deal_id is null
     and (dl.submitted_by_user_id = uid or a.user_id = uid or public.is_sam());
  if d.id is null then return jsonb_build_object('ok', false, 'reason', 'not_your_deal'); end if;
  v_from := concat_ws(' ', initcap(d.first_name), upper(nullif(left(coalesce(d.last_name, ''), 1), '')));
  for person in select value from jsonb_array_elements(p_people) limit 3 loop
    v_first := left(btrim(coalesce(person->>'first_name', '')), 60);
    v_phone := right(regexp_replace(coalesce(person->>'phone', ''), '[^0-9]', '', 'g'), 10);
    if v_first = '' or v_phone !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' or v_phone = d.client_phone
       or exists (select 1 from public.lead_contact_dnc x where x.phone10 = v_phone)
       or exists (select 1 from public.agentlink_clients c
                   where c.agent_id = d.agent_id and public.consumer_phone10(c.phone) = v_phone) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    insert into public.agentlink_clients (agent_id, first_name, last_name, phone, pipeline_stage, external_source, external_id,
      lead_import_source, referred_from_client_first_name, referred_from_client_last_name, next_action_date, next_action_notes)
    values (d.agent_id, v_first, nullif(left(btrim(coalesce(person->>'last_name', '')), 60), ''), v_phone, 'NEW_INITIAL', 'apex',
      'deal-referral:' || d.id::text || ':' || v_phone, 'referral', d.first_name, d.last_name, now(),
      'Referral from ' || coalesce(nullif(v_from, ''), 'a client') || '. Call by hand.');
    v_added := v_added + 1;
  end loop;
  return jsonb_build_object('ok', true, 'added', v_added, 'skipped', v_skipped);
end
$function$;

revoke all on function public.deal_add_referrals(uuid, jsonb) from public, anon;
grant execute on function public.deal_add_referrals(uuid, jsonb) to authenticated;
