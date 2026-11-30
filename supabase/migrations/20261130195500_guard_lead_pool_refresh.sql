-- Workday uptime: preserve the last committed snapshot when a redundant rebuild is requested.
-- The hourly :17 job remains authoritative. A 45-minute minimum leaves room for a
-- scheduled rebuild to finish as much as 15 minutes into its hour.
create or replace function public.refresh_lead_pool_snapshot()
returns jsonb
language plpgsql security definer
set search_path to 'public'
set work_mem to '32MB'
as $$
declare
  t0 timestamptz := clock_timestamp();
  t1 timestamptz;
  n integer;
  ms integer;
  st jsonb := '{}'::jsonb;
  last_success timestamptz;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('public.refresh_lead_pool_snapshot', 0)) then
    return jsonb_build_object('skipped', 'already_running');
  end if;

  select refreshed_at into last_success from public.lead_pool_snapshot_meta where id;
  if last_success > t0 - interval '45 minutes' then
    return jsonb_build_object('skipped', 'snapshot_recent', 'refreshed_at', last_success);
  end if;

  update public.lead_pool_snapshot_meta set started_at = t0 where id;
  t1 := clock_timestamp();
  refresh materialized view concurrently public.mat_lead_phone_fix;
  st := st || jsonb_build_object('phone_fix_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  t1 := clock_timestamp();
  refresh materialized view concurrently public.mat_lead_pool;
  st := st || jsonb_build_object('pool_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  -- MP-LEAD-COUNTS-SLIM: the count path's phone-flagged copy follows the pool it was cut from.
  t1 := clock_timestamp();
  refresh materialized view concurrently public.mat_lead_pool_slim;
  st := st || jsonb_build_object('slim_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  -- MP-LEAD-PHONE-READYMODE-b: packs already handed out pick up new ReadyMode-number evidence.
  t1 := clock_timestamp();
  perform public.fn_repair_pack_phones();
  st := st || jsonb_build_object('repair_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  -- The pool tiles and the filter lists are worked out once here, not on every page visit: over ~450k rows they
  -- took about 10 seconds each, past the 8-second limit a signed-in page call gets.
  t1 := clock_timestamp();
  begin
    perform public.fn_lead_pool_stats_refresh();
  exception when others then
    update public.lead_pool_stats set last_error = sqlerrm, error_at = now() where id;
  end;
  st := st || jsonb_build_object('stats_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  select count(*)::int into n from public.mat_lead_pool;
  ms := (extract(epoch from (clock_timestamp() - t0)) * 1000)::int;
  update public.lead_pool_snapshot_meta
     set refreshed_at = clock_timestamp(), rows = n, duration_ms = ms, last_error = null, steps = st
   where id;
  return jsonb_build_object('rows', n, 'duration_ms', ms, 'steps', st);
exception when others then
  update public.lead_pool_snapshot_meta set last_error = sqlerrm, error_at = now(), steps = st where id;
  return jsonb_build_object('error', sqlerrm, 'steps', st);
end $$;
