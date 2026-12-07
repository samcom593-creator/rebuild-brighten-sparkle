set local lock_timeout='2s';

-- The most recent committed, enabled hourly refill. Keep only counters and
-- times so service operators can verify empty runs without scanning cron logs.
create table if not exists galaxy_operations.hourly_refill_receipt (
  singleton boolean primary key default true check(singleton),
  started_at timestamptz not null,
  completed_at timestamptz not null,
  granted_packs integer not null check(granted_packs>=0),
  granted_leads integer not null check(granted_leads>=0)
);
alter table galaxy_operations.hourly_refill_receipt enable row level security;
revoke all on galaxy_operations.hourly_refill_receipt from public,anon,authenticated,service_role;
grant usage on schema galaxy_operations to service_role;
grant select on galaxy_operations.hourly_refill_receipt to service_role;

-- Patch the success exit in the installed procedure. A disabled run exits
-- earlier; a failed transaction rolls the receipt back with the assignments.
do $migration$
declare
  body text:=pg_get_functiondef('public.fn_morning_leads_cron()'::regprocedure);
  anchor constant text:='  v_rows jsonb;';
  success constant text:=E'  return jsonb_build_object(\n    ''ran'', true,';
  write_receipt constant text:=$sql$  insert into galaxy_operations.hourly_refill_receipt
    (singleton,started_at,completed_at,granted_packs,granted_leads)
  select true,v_refill_started_at,clock_timestamp(),count(*)::integer,
         coalesce(sum((g.entry->>'leads')::integer),0)::integer
  from jsonb_array_elements(v_rows) g(entry)
  where g.entry->>'decision'='granted'
  on conflict(singleton) do update set
    started_at=excluded.started_at,completed_at=excluded.completed_at,
    granted_packs=excluded.granted_packs,granted_leads=excluded.granted_leads;
$sql$;
begin
  if position(write_receipt in body)>0 then return; end if;
  if length(body)-length(replace(body,anchor,''))<>length(anchor)
     or length(body)-length(replace(body,success,''))<>length(success) then
    raise exception 'Unrecognized morning refill success path';
  end if;
  body:=replace(body,anchor,E'  v_refill_started_at timestamptz:=clock_timestamp();\n'||anchor);
  execute replace(body,success,write_receipt||success);
end $migration$;
