-- The refill turn started in the same half second as the other every-minute
-- jobs, counted them as a busy database and gave up nine turns in ten.
-- Production is quiet again 1.2 seconds after the minute (measured
-- 2026-12-30), so the job waits 2 seconds before it looks. The busy check
-- itself is unchanged.
do $schedule$
begin
  if exists(select from pg_catalog.pg_extension where extname='pg_cron') then
    perform cron.schedule('galaxy-producer-stock','* 0-4,12-23 * * *',
      'set statement_timeout=''10s''; select pg_sleep(2); select galaxy_operations.stock_tick()');
  end if;
end $schedule$;
