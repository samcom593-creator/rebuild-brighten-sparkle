-- MP-CFO-DB-OOM-DECONCURRENTLY (2026-12-03)
-- Root cause: refresh_lead_pool_snapshot() ran 3x REFRESH MATERIALIZED VIEW CONCURRENTLY,
-- 7x/morning (cron job 149, 22:00-04:45 America/Phoenix). CONCURRENTLY on mat_lead_pool (523MB)
-- + mat_lead_pool_slim (123MB) needs ~1GB+ transient (full new copy + diff) on a 1GB box ->
-- OOM-crashes Postgres 6-9x/day, dropping every connection (money read-path, funnel, CRM, auth).
-- Fix: convert the two large refreshes to plain (in-place) REFRESH. They run overnight in the
-- already-gated protected window, so the brief ACCESS EXCLUSIVE lock is far cheaper than a box crash.
-- The 88kB mat_lead_phone_fix stays CONCURRENTLY (zero OOM contribution, stays non-blocking).
-- Reversible: rollback/refresh_lead_pool_snapshot_ROLLBACK_2026-12-03.sql
CREATE OR REPLACE FUNCTION public.refresh_lead_pool_snapshot()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET work_mem TO '32MB'
AS $function$
declare
  t0 timestamptz := clock_timestamp();
  t1 timestamptz;
  n integer;
  ms integer;
  st jsonb := '{}'::jsonb;
  last_success timestamptz;
  minimum_age interval := interval '60 minutes';
begin
  -- Every caller (including a manual refresh) is subject to the same window.
  if not public.fn_lead_pool_rebuild_open(t0) then
    select refreshed_at into last_success from public.lead_pool_snapshot_meta where id;
    return jsonb_build_object('skipped', 'protected_hours', 'refreshed_at', last_success);
  end if;
  if not exists (
    select 1 from pg_catalog.pg_settings
    where name = 'statement_timeout' and setting::bigint between 1 and 720000
  ) then
    return jsonb_build_object('skipped', 'bounded_statement_timeout_required', 'max_timeout_seconds', 720);
  end if;

  if current_setting('application_name') = 'pg_cron'
     and current_setting('apex.lead_pool_scheduled_refresh', true) = 'on' then
    minimum_age := interval '45 minutes';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('public.refresh_lead_pool_snapshot', 0)) then
    return jsonb_build_object('skipped', 'already_running');
  end if;

  select refreshed_at into last_success from public.lead_pool_snapshot_meta where id;
  if last_success > t0 - minimum_age then
    return jsonb_build_object('skipped', 'snapshot_recent', 'refreshed_at', last_success);
  end if;

  update public.lead_pool_snapshot_meta set started_at = t0 where id;
  t1 := clock_timestamp();
  -- 88kB matview: CONCURRENTLY is memory-free here, keep it non-blocking.
  refresh materialized view concurrently public.mat_lead_phone_fix;
  st := st || jsonb_build_object('phone_fix_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  t1 := clock_timestamp();
  -- 523MB: plain (in-place) refresh — CONCURRENTLY here was the OOM trigger on the 1GB box.
  refresh materialized view public.mat_lead_pool;
  st := st || jsonb_build_object('pool_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  -- MP-LEAD-COUNTS-SLIM: the count path's phone-flagged copy follows the pool it was cut from.
  t1 := clock_timestamp();
  -- 123MB: plain (in-place) refresh — second OOM contributor.
  refresh materialized view public.mat_lead_pool_slim;
  st := st || jsonb_build_object('slim_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
  -- MP-LEAD-PHONE-READYMODE-b: packs already handed out pick up new ReadyMode-number evidence.
  t1 := clock_timestamp();
  perform public.fn_repair_pack_phones();
  st := st || jsonb_build_object('repair_ms', (extract(epoch from (clock_timestamp() - t1)) * 1000)::int);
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
end $function$;