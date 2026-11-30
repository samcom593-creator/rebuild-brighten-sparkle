-- The native Call Logs export provides campaign fields keyed by its Call Log ID.
-- Keep these fields outside call ingestion so later vendor pulls cannot erase them.
create table public.readymode_call_campaign_evidence (
  call_id uuid primary key references public.readymode_dialer_calls(id) on delete cascade,
  original_campaign text,
  current_campaign text,
  original_lead_file text,
  call_source text,
  call_type text,
  vendor_profile_id text,
  vendor_original_lead_id text,
  recording_id text,
  recording_seconds integer check (recording_seconds between 0 and 86400),
  export_sha256 text not null check (export_sha256 ~ '^[0-9a-f]{64}$'),
  imported_at timestamptz not null default now(),
  check (original_campaign is not null or current_campaign is not null or original_lead_file is not null)
);
alter table public.readymode_call_campaign_evidence enable row level security;
revoke all on table public.readymode_call_campaign_evidence from public, anon, authenticated;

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
    select c.id, c.call_started_at, c.lead_phone10, n.original_campaign, n.current_campaign,
      n.original_lead_file, n.call_id is not null as has_vendor_source,
      lower(nullif(btrim(c.lead_first_name), '')) as first_name,
      lower(nullif(btrim(c.lead_last_name), '')) as last_name,
      coalesce(canonical.user_id, a.user_id) as user_id,
      lower(nullif(btrim(c.agent_raw), '')) as login,
      coalesce(n.recording_seconds,c.duration_seconds) > 300 as presentation,
      lower(nullif(btrim(c.disposition), '')) as disposition,
      nullif(btrim(c.recording_url), '') is not null as recording_link
    from public.readymode_dialer_calls c
    left join public.readymode_call_campaign_evidence n on n.call_id=c.id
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
  ), classified as (
    select c.*,
      case when c.has_vendor_source then 'readymode'
        when a.variants = 1 then 'assigned'
        when a.variants > 1 or i.variants > 1 then 'ambiguous'
        when i.variants = 1 then 'inventory'
        else 'unknown' end as evidence,
      case when a.variants = 1 then a.category end as category,
      case when c.has_vendor_source then coalesce(c.original_campaign, c.current_campaign)
        when coalesce(a.variants, 0) <= 1 and i.variants = 1 then i.campaign end as campaign,
      case when c.has_vendor_source then c.original_lead_file
        when coalesce(a.variants, 0) <= 1 and i.variants = 1 then i.batch end as batch,
      c.presentation and (
        exists (select 1 from public.readymode_call_transcripts t where t.call_id=c.id)
        or exists (select 1 from public.readymode_recordings r
          join public.readymode_call_transcripts t on t.recording_id=r.id where r.call_id=c.id)
      ) as transcribed,
      c.presentation and exists (select 1 from public.readymode_call_analysis m
        where m.call_id=c.id and m.overall_score is not null) as graded
    from scope_calls c
    left join assignment a on a.id = c.id
    left join inventory i using (lead_phone10, first_name, last_name)
  ), breakdown as (
    select evidence, category, campaign, batch, count(*) as calls,
      count(*) filter (where presentation) as presentations,
      count(*) filter (where disposition = 'completed sale') as sales
    from classified
    group by 1,2,3,4
    order by calls desc, evidence, category, campaign, batch
    limit 50
  ), campaigns as (
    select coalesce(original_campaign, current_campaign) as campaign,
      count(*) as calls, count(*) filter (where presentation) as presentations,
      count(*) filter (where disposition = 'completed sale') as sales,
      count(*) filter (where presentation and disposition = 'completed sale') as presentation_sales
    from classified where has_vendor_source and coalesce(original_campaign, current_campaign) is not null
    group by 1 order by calls desc, campaign
  ), coaching as (
    select m.call_id, c.call_started_at, m.overall_score as score, m.stage_reached,
      m.coaching_notes, m.strengths, m.improvements
    from scope_calls c join public.readymode_call_analysis m on m.call_id=c.id
    where m.model='galaxy-coach-review-v1' and c.presentation
    order by c.call_started_at desc, m.call_id limit 10
  ), review as (
    select login, count(*) as calls, count(*) filter (where presentation) as presentations
    from classified where user_id is null and p_team is true
    group by login order by calls desc limit 20
  )
  select jsonb_build_object(
    'calls', count(*),
    'native', count(*) filter (where evidence = 'readymode'),
    'assigned', count(*) filter (where evidence = 'assigned'),
    'inventory', count(*) filter (where evidence = 'inventory'),
    'ambiguous', count(*) filter (where evidence = 'ambiguous'),
    'unknown', count(*) filter (where evidence = 'unknown'),
    'unresolved_presentations', count(*) filter (where presentation and disposition is not distinct from 'not available'),
    'presentation_links', count(*) filter (where presentation and recording_link),
    'presentation_transcripts', count(*) filter (where transcribed),
    'presentation_grades', count(*) filter (where graded),
    'campaigns', coalesce((select jsonb_agg(to_jsonb(v) order by v.calls desc,v.campaign) from campaigns v), '[]'::jsonb),
    'coaching', coalesce((select jsonb_agg(to_jsonb(m) - 'call_id' order by m.call_started_at desc) from coaching m), '[]'::jsonb),
    'breakdown', coalesce((select jsonb_agg(to_jsonb(b) order by b.calls desc, b.evidence, b.category, b.campaign, b.batch) from breakdown b), '[]'::jsonb),
    'identity_review', coalesce((select jsonb_agg(to_jsonb(r) order by r.calls desc) from review r), '[]'::jsonb)
  ) into v_report from classified;
  return v_report;
end;
$$;

revoke all on function public.readymode_training_sources(integer, boolean) from public, anon, authenticated;
grant execute on function public.readymode_training_sources(integer, boolean) to authenticated;

-- Aggregate Readymode activity for Training without granting access to raw calls or lead phone numbers.
create or replace function public.readymode_training_audit(p_days integer default 30, p_team boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_result jsonb;
begin
  if v_user is null or (p_team is true and public.can_view_sold_calls() is not true) then
    raise exception 'Call audit access denied' using errcode = '42501';
  end if;

  if p_days is null or p_days not in (7, 30) then
    raise exception 'Report period must be 7 or 30 days' using errcode = '22023';
  end if;

  with calls as (
    select
      coalesce(a.canonical_agent_id, c.agent_id) as agent_id,
      (c.call_started_at at time zone 'America/Phoenix')::date as day,
      nullif(c.lead_phone10, '') as phone,
      coalesce(nullif(btrim(c.disposition), ''), 'No result logged') as result,
      nullif(coalesce(n.recording_seconds,c.duration_seconds), 0) as seconds,
      case when n.recording_seconds is null then c.raw->>'Calltime' end as vendor_duration
    from public.readymode_dialer_calls c
    left join public.readymode_call_campaign_evidence n on n.call_id=c.id
    left join public.agents a on a.id = c.agent_id
    where c.call_started_at >= ((v_today - (p_days - 1))::timestamp at time zone 'America/Phoenix')
      and c.call_started_at < ((v_today + 1)::timestamp at time zone 'America/Phoenix')
      and (p_team is true or c.agent_id is not null)
  ), classified as (
    select *,
      coalesce(seconds > 300, false) as presentation,
      lower(result) = 'completed sale' as sold,
      coalesce(seconds = 300 and vendor_duration ~* '>\s*5\s+min\s*<', false) as rounded_five,
      (seconds is null or seconds < 0)
        and not coalesce(vendor_duration ~* '<\s*(30s|1m)</small>', false) as unknown_duration
    from calls
  ), daily as (
    select agent_id, day, count(*) as calls, count(distinct phone) as unique_numbers,
      count(*) filter (where presentation) as presentations, count(*) filter (where sold) as sales
    from classified
    group by agent_id, day
  ), results as (
    select agent_id, result, count(*) as calls, count(*) filter (where presentation) as presentations
    from classified
    group by agent_id, result
  ), summary as (
    select agent_id, count(*) as calls, count(distinct phone) as unique_numbers,
      count(*) filter (where phone is null) as missing_phone,
      count(distinct day) as active_days, count(*) filter (where day = v_today) as calls_today,
      count(*) filter (where day = v_today and presentation) as presentations_today,
      count(*) filter (where presentation) as presentations, count(*) filter (where sold) as sales,
      count(*) filter (where sold and presentation) as presentation_sales,
      count(*) filter (where unknown_duration) as unknown_duration,
      count(*) filter (where rounded_five) as rounded_five,
      count(*) filter (where seconds > 0) as numeric_durations,
      round(avg(seconds) filter (where seconds > 0)) as avg_recorded_seconds,
      round(avg(seconds) filter (where presentation)) as avg_presentation_seconds
    from classified
    group by agent_id
  ), benchmark as (
    select case when count(*) >= 5 then jsonb_build_object(
      'agents', count(*),
      'calls_per_day', round(avg(s.calls::numeric / s.active_days), 1),
      'unique_numbers_per_day', round(avg(d.unique_numbers_per_day), 1),
      'presentations_per_day', round(avg(s.presentations::numeric / s.active_days), 1),
      'presentation_sales', sum(s.presentation_sales),
      'presentations', sum(s.presentations),
      'close_pct', case when sum(s.presentations) >= 20 then
        round(100.0 * sum(s.presentation_sales) / nullif(sum(s.presentations), 0), 1) end
    ) end as comparison
    from summary s
    join public.agents a on a.id = s.agent_id
    join (
      select agent_id, avg(unique_numbers) as unique_numbers_per_day
      from daily where agent_id is not null group by agent_id
    ) d on d.agent_id = s.agent_id
    where a.status::text = 'active' and a.is_inactive is not true and a.is_deactivated is not true
  ), report as (
    select s.*,
      coalesce(a.display_name, 'Unmapped Readymode activity') as agent_name,
      round(s.calls::numeric / s.active_days, 1) as calls_per_day,
      round(s.presentations::numeric / s.active_days, 1) as presentations_per_day,
      round(100.0 * s.presentation_sales / nullif(s.presentations, 0), 1) as close_pct,
      d.unique_numbers_per_day,
      case when p_team is not true then coalesce(d.days, '[]'::jsonb) end as days,
      case when p_team is not true then coalesce(r.breakdown, '[]'::jsonb) end as results
    from summary s
    left join public.agents a on a.id = s.agent_id
    left join lateral (
      select round(avg(day_row.unique_numbers), 1) as unique_numbers_per_day,
        jsonb_agg(to_jsonb(day_row) - 'agent_id' order by day_row.day desc) filter (where p_team is not true) as days
      from daily day_row where day_row.agent_id is not distinct from s.agent_id
    ) d on true
    left join lateral (
      select jsonb_agg(to_jsonb(result_row) - 'agent_id' order by result_row.calls desc, result_row.result) as breakdown
      from results result_row where p_team is not true and result_row.agent_id is not distinct from s.agent_id
    ) r on true
    where p_team is true or a.user_id = v_user
  )
  select jsonb_build_object(
    'from_day', v_today - (p_days - 1), 'through_day', v_today,
    'benchmark', case when p_team is true or (count(*) > 0 and exists (
      select 1 from public.agents a where a.user_id = v_user
        and a.status::text = 'active' and a.is_inactive is not true and a.is_deactivated is not true
    )) then (select comparison from benchmark) end,
    'last_import_at', (select h.live_last_import_at from public.v_readymode_ingest_health h limit 1),
    'rows', coalesce(jsonb_agg(to_jsonb(report) order by report.calls desc, report.agent_name), '[]'::jsonb)
  ) into v_result from report;

  return v_result;
end;
$$;

revoke all on function public.readymode_training_audit(integer, boolean) from public, anon, authenticated;
grant execute on function public.readymode_training_audit(integer, boolean) to authenticated;
