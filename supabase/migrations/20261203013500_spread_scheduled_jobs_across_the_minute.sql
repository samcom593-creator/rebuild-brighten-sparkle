-- Most recurring jobs were written as */5, */10 or */15, so about twenty of
-- them opened a database connection in the same second at :00, :05 and :10.
-- The instance allows 60 connections and idles near 45, and those bursts are
-- when it answered "too many clients" on 2026-12-02. Keep every job's cadence
-- and move each to its own minute offset so the bursts stop. Jobs that already
-- carry an offset, and jobs on other schedules, are left as they are.
do $migration$
declare
  job record;
  step integer;
  slot integer;
begin
  for job in
    select j.jobid, j.schedule,
           row_number() over (partition by j.schedule order by j.jobname) as position
    from cron.job j
    where j.active and j.schedule in ('*/5 * * * *', '*/10 * * * *', '*/15 * * * *')
  loop
    step := split_part(split_part(job.schedule, ' ', 1), '/', 2)::integer;
    -- Walk the offsets with a stride that visits every minute of the cycle.
    slot := (job.position * case step when 5 then 2 when 10 then 3 else 4 end) % step;
    continue when slot = 0;
    perform cron.alter_job(job.jobid, schedule := format('%s-59/%s * * * *', slot, step));
  end loop;
end;
$migration$;
