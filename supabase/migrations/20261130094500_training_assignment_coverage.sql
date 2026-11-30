-- Current assignments are the denominator. Evidence starts at the later of
-- the assignment, item creation, and beginning of the selected report window.
create function public.training_assignment_coverage(p_days integer, p_team boolean default false)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_from timestamptz;
  v_report jsonb;
begin
  if v_user is null or (p_team is true and public.can_view_sold_calls() is not true) then
    raise exception 'Assignment coverage access denied' using errcode = '42501';
  end if;
  if p_days is null or p_days not in (7, 30) then
    raise exception 'Report period must be 7 or 30 days' using errcode = '22023';
  end if;
  v_from := (((now() at time zone 'America/Phoenix')::date - (p_days - 1))::timestamp at time zone 'America/Phoenix');

  with assignments as materialized (
    select i.id, g.user_id, g.id as grant_id, i.phone10, i.first_name, i.last_name,
      coalesce(i.source_kind, 'unknown') as category,
      greatest(g.granted_at, i.added_at, v_from) as evidence_from,
      i.status in ('new', 'no_answer', 'callback', 'appointment')
        and (i.callback_at is null or i.callback_at <= now())
        and w.callable as ready
    from public.lead_bundle_grants g
    join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
    join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
    cross join lateral public.lead_calling_window(i.state, i.phone10) w
    where (p_team is true or g.user_id = v_user) and g.revoked_at is null
      and i.phone10 ~ '^[0-9]{10}$' and i.status not in ('do_not_call', 'bad_number')
      and i.attrs->'invalid_number' is distinct from 'true'::jsonb
      and not exists (select 1 from public.agent_access_suspensions s where s.user_id = g.user_id and s.lifted_at is null)
      and not exists (select 1 from public.lead_contact_dnc d where d.phone10 in (i.phone10, i.attrs->>'replaced_phone10'))
      and not exists (select 1 from public.mat_lead_pool m where m.phone10=i.phone10 and
        (m.flags @> '{"true_dnc":true}' or m.flags @> '{"current_client":true}' or m.flags @> '{"import_review_required":true}'))
  ), coverage as (
    select a.*,
      exists (select 1 from public.lead_phone_reveals r where r.item_id=a.id and r.grant_id=a.grant_id
        and r.actor=a.user_id and r.phone10=a.phone10 and r.revealed_at between a.evidence_from and now()) as revealed,
      exists (select 1 from public.lead_bundle_events e where e.item_id=a.id and e.actor=a.user_id
        and e.action='dial_tap' and e.at between a.evidence_from and now()) as app_opened,
      exists (select 1 from public.lead_bundle_events e where e.item_id=a.id and e.actor=a.user_id
        and e.action='status' and e.detail->>'status' in ('no_answer', 'callback', 'appointment', 'sold', 'not_interested', 'bad_number', 'do_not_call')
        and e.at between a.evidence_from and now()) as outcome_logged,
      exists (
        select 1 from public.readymode_dialer_calls c
        join public.agents agent on agent.id=c.agent_id
        left join public.agents canonical on canonical.id=agent.canonical_agent_id
        where c.lead_phone10=a.phone10 and c.call_started_at between a.evidence_from and now()
          and coalesce(canonical.user_id, agent.user_id)=a.user_id
          and lower(coalesce(c.raw->>'call_type', c.raw->>'direction', '')) in ('manual','dialer','outbound')
          and nullif(lower(btrim(c.lead_first_name)), '')=nullif(lower(btrim(a.first_name)), '')
          and nullif(lower(btrim(c.lead_last_name)), '')=nullif(lower(btrim(a.last_name)), '')
      ) as provider_attempt
    from assignments a
  ), grouped as (
    select user_id, category, count(*) as eligible,
      count(*) filter (where revealed) as revealed,
      count(*) filter (where app_opened) as app_opened,
      count(*) filter (where provider_attempt) as provider_attempt,
      count(*) filter (where outcome_logged) as outcome_logged,
      count(*) filter (where ready and not (app_opened or provider_attempt or outcome_logged)) as ready_without_activity,
      count(*) filter (where not (app_opened or provider_attempt or outcome_logged)) as no_activity_in_period
    from coverage group by grouping sets ((category), (user_id, category))
  ), per_agent as (
    select user_id, jsonb_agg(to_jsonb(g) - 'user_id' order by g.category) as categories
    from grouped g where user_id is not null and p_team is true group by user_id
  )
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(to_jsonb(g) - 'user_id' order by g.category)
      from grouped g where user_id is null), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', p.user_id, 'name', n.name, 'categories', p.categories
      ) order by n.name nulls last, p.user_id)
      from per_agent p left join lateral (
        select nullif(btrim(a.display_name), '') as name
        from public.agents a where a.user_id=p.user_id
        order by (a.canonical_agent_id is null) desc, a.created_at, a.id limit 1
      ) n on true), '[]'::jsonb)
  ) into v_report;
  return v_report;
end;
$$;
revoke all on function public.training_assignment_coverage(integer, boolean) from public, anon, authenticated;
grant execute on function public.training_assignment_coverage(integer, boolean) to authenticated;

create index if not exists lead_bundle_events_status_item_actor_at
  on public.lead_bundle_events(item_id, actor, at)
  where action = 'status';
