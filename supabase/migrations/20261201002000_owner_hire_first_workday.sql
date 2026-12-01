-- The field-start checkpoint is the hire's first Phoenix workday. The
-- first-deal review still uses the third workday in the same calendar.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.owner_production_worklist(date,date)'::regprocedure);
  v_old constant text := 'calendar.days[2] as field_due, calendar.days[3] as deal_due';
  v_new constant text := 'calendar.days[1] as field_due, calendar.days[3] as deal_due';
begin
  if strpos(v_definition, v_new) > 0 then
    return;
  end if;
  if length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) then
    raise exception 'Unexpected owner production worklist field checkpoint';
  end if;

  execute replace(v_definition, v_old, v_new);
end;
$migration$;
