-- An external daily reconciliation can supply AP but is not an individual posted deal.
-- Preserve the premium sums and existing security/target settings in this owner report.
do $migration$
declare
  definition text := pg_get_functiondef('public.fn_daily_standard()'::regprocedure);
  previous text;
  corrected text;
begin
  for previous, corrected in select * from (values
    ('count(*) filter (where posted_date = v_today)', 'count(*) filter (where posted_date = v_today and origin is distinct from ''external_daily_gap'')'),
    ('count(*) filter (where posted_date >= v_ms)', 'count(*) filter (where posted_date >= v_ms and origin is distinct from ''external_daily_gap'')'),
    ('count(v.row_key) filter (where v.posted_date = v_today)', 'count(v.row_key) filter (where v.posted_date = v_today and v.origin is distinct from ''external_daily_gap'')'),
    ('count(v.row_key) filter (where v.posted_date > v_today - 7)', 'count(v.row_key) filter (where v.posted_date > v_today - 7 and v.origin is distinct from ''external_daily_gap'')')
  ) as edits(old_text, new_text) loop
    if strpos(definition, corrected) > 0 then continue; end if;
    if length(definition) - length(replace(definition, previous, '')) <> length(previous) then
      raise exception 'Unexpected fn_daily_standard deal count expression';
    end if;
    definition := replace(definition, previous, corrected);
  end loop;
  execute definition;
end;
$migration$;
