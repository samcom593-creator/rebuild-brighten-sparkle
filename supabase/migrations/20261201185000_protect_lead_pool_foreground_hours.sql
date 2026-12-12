-- The large inventory rebuild competes with interactive database reads.
-- Publish the last committed snapshot through the workday while assignments and
-- holds continue to use their existing live checks. Phoenix does not change offsets.
create or replace function public.fn_lead_pool_rebuild_open(p_at timestamptz)
returns boolean
language sql immutable strict security invoker set search_path = public
as $window$
  select (p_at at time zone 'America/Phoenix')::time >= time '22:00'
      or (p_at at time zone 'America/Phoenix')::time < time '04:45';
$window$;

revoke all on function public.fn_lead_pool_rebuild_open(timestamptz) from public, anon, authenticated;

do $migration$
declare
  definition text := pg_get_functiondef('public.refresh_lead_pool_snapshot()'::regprocedure);
  anchor constant text := $code$  if current_setting('application_name') = 'pg_cron'$code$;
  active_job bigint;
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Unexpected lead pool snapshot runner definition';
  end if;
  if coalesce(current_setting('cron.timezone', true), 'GMT') not in ('GMT', 'UTC', 'Etc/UTC') then
    raise exception 'Lead pool night schedule requires pg_cron in UTC';
  end if;

  execute replace(definition, anchor, $code$  -- Every caller (including a manual refresh) is subject to the same window.
  -- The closing buffer exceeds the accepted 12-minute statement budget.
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

$code$ || anchor);

  select j.jobid into strict active_job from cron.job j where j.jobname = 'apex-lead-pool-snapshot';
  -- 22:17 through 04:17 Phoenix. A completed run consumes at most 12 minutes,
  -- leaving at least 48 minutes before the next tick and clearing its 45-minute age gate.
  perform cron.alter_job(active_job,
    schedule := '17 5-11 * * *',
    command := $job$set statement_timeout = '12min'; set lock_timeout = '2s'; set local apex.lead_pool_scheduled_refresh = 'on'; select public.refresh_lead_pool_snapshot();$job$);
end;
$migration$;
