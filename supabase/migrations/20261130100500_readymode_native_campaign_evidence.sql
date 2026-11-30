-- The native Call Logs export provides campaign fields keyed by its Call Log ID.
-- Keep these fields outside call ingestion so later vendor pulls cannot erase them.
create table public.readymode_call_campaign_evidence (
  call_id uuid primary key references public.readymode_dialer_calls(id) on delete cascade,
  original_campaign text,
  current_campaign text,
  original_lead_file text,
  call_source text,
  call_type text,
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
      c.duration_seconds > 300 as presentation,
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
