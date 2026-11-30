-- Keep supplier/campaign evidence distinct from the dialer call type.
create or replace function public.readymode_training_sources(p_days integer default 30, p_team boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_report jsonb;
begin
  if v_user is null or (p_team is true and public.can_view_sold_calls() is not true) then
    raise exception 'Call audit access denied' using errcode = '42501';
  end if;
  if p_days is null or p_days not in (7, 30) then
    raise exception 'Report period must be 7 or 30 days' using errcode = '22023';
  end if;

  with scope_calls as materialized (
    select c.id, c.call_started_at, c.lead_phone10,
      lower(nullif(btrim(c.lead_first_name), '')) as first_name,
      lower(nullif(btrim(c.lead_last_name), '')) as last_name,
      coalesce(canonical.user_id, a.user_id) as user_id,
      lower(nullif(btrim(c.agent_raw), '')) as login,
      c.duration_seconds > 300 as presentation,
      lower(nullif(btrim(c.disposition), '')) as disposition,
      nullif(btrim(c.recording_url), '') is not null as recording_link
    from public.readymode_dialer_calls c
    left join public.agents a on a.id = c.agent_id
    left join public.agents canonical on canonical.id = a.canonical_agent_id
    where c.call_started_at >= ((v_today - (p_days - 1))::timestamp at time zone 'America/Phoenix')
      and c.call_started_at < ((v_today + 1)::timestamp at time zone 'America/Phoenix')
      and (p_team is true or coalesce(canonical.user_id, a.user_id) = v_user)
  ), call_keys as (
    select distinct lead_phone10, first_name, last_name from scope_calls
    where lead_phone10 is not null and first_name is not null and last_name is not null
  ), inventory as materialized (
    select k.lead_phone10, k.first_name, k.last_name,
      count(distinct (nullif(btrim(r.campaign), ''), nullif(btrim(r.batch_name), ''))) as variants,
      min(nullif(btrim(r.campaign), '')) as campaign,
      min(nullif(btrim(r.batch_name), '')) as batch
    from call_keys k
    join public.readymode_leads r on r.phone10 = k.lead_phone10
      and lower(btrim(r.first_name)) = k.first_name and lower(btrim(r.last_name)) = k.last_name
    where nullif(btrim(r.campaign), '') is not null or nullif(btrim(r.batch_name), '') is not null
    group by 1, 2, 3
  ), assignment as materialized (
    select c.id, count(distinct i.id) as variants, min(i.source_kind) as category
    from scope_calls c
    join public.lead_bundle_items i on i.phone10 = c.lead_phone10
      and lower(btrim(i.first_name)) = c.first_name and lower(btrim(i.last_name)) = c.last_name
      and i.added_at <= c.call_started_at and (i.removed_at is null or i.removed_at > c.call_started_at)
    join public.lead_bundles b on b.id = i.bundle_id
      and (b.archived_at is null or b.archived_at > c.call_started_at)
    join public.lead_bundle_grants g on g.bundle_id = i.bundle_id and g.user_id = c.user_id
      and g.granted_at <= c.call_started_at and (g.revoked_at is null or g.revoked_at > c.call_started_at)
    group by c.id
  ), transcribed_calls as materialized (
    select distinct r.call_id
    from public.readymode_recordings r join public.readymode_call_transcripts t on t.recording_id = r.id
  ), classified as (
    select c.*,
      case when a.variants = 1 then 'assigned'
        when a.variants > 1 or i.variants > 1 then 'ambiguous'
        when i.variants = 1 then 'inventory'
        else 'unknown' end as evidence,
      case when a.variants = 1 then a.category end as category,
      case when coalesce(a.variants, 0) <= 1 and i.variants = 1 then i.campaign end as campaign,
      case when coalesce(a.variants, 0) <= 1 and i.variants = 1 then i.batch end as batch,
      c.presentation and t.call_id is not null as transcribed
    from scope_calls c
    left join assignment a on a.id = c.id
    left join transcribed_calls t on t.call_id = c.id
    left join inventory i using (lead_phone10, first_name, last_name)
  ), breakdown as (
    select evidence, category, campaign, batch, count(*) as calls,
      count(*) filter (where presentation) as presentations,
      count(*) filter (where disposition = 'completed sale') as sales
    from classified
    group by 1,2,3,4
    order by calls desc, evidence, category, campaign, batch
    limit 50
  ), review as (
    select login, count(*) as calls, count(*) filter (where presentation) as presentations
    from classified where user_id is null and p_team is true
    group by login order by calls desc limit 20
  )
  select jsonb_build_object(
    'calls', count(*),
    'assigned', count(*) filter (where evidence = 'assigned'),
    'inventory', count(*) filter (where evidence = 'inventory'),
    'ambiguous', count(*) filter (where evidence = 'ambiguous'),
    'unknown', count(*) filter (where evidence = 'unknown'),
    'unresolved_presentations', count(*) filter (where presentation and disposition is not distinct from 'not available'),
    'presentation_links', count(*) filter (where presentation and recording_link),
    'presentation_transcripts', count(*) filter (where transcribed),
    'breakdown', coalesce((select jsonb_agg(to_jsonb(b) order by b.calls desc, b.evidence, b.category, b.campaign, b.batch) from breakdown b), '[]'::jsonb),
    'identity_review', coalesce((select jsonb_agg(to_jsonb(r) order by r.calls desc) from review r), '[]'::jsonb)
  ) into v_report from classified;
  return v_report;
end;
$$;

revoke all on function public.readymode_training_sources(integer, boolean) from public, anon, authenticated;
grant execute on function public.readymode_training_sources(integer, boolean) to authenticated;
