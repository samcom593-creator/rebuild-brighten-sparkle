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
      nullif(c.duration_seconds, 0) as seconds,
      c.raw->>'Calltime' as vendor_duration
    from public.readymode_dialer_calls c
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
