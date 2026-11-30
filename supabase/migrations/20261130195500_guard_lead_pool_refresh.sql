-- Workday uptime: preserve the last committed snapshot when a redundant rebuild is requested.
-- Reserve the hour before a scheduled refresh for the regular :17 job. Its
-- shorter threshold leaves room for a rebuild to finish within 15 minutes.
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
  minimum_age interval := interval '60 minutes';
begin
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

select cron.alter_job(
  (select jobid from cron.job where jobname = 'apex-lead-pool-snapshot'),
  command := $job$set statement_timeout = '30min'; set local apex.lead_pool_scheduled_refresh = 'on'; select public.refresh_lead_pool_snapshot();$job$
);
