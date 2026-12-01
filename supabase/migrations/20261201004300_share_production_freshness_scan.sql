-- Both aggregates use the same attributed production rows. Read the
-- canonical rollup once within the statement and keep the existing verdicts.
do $migration$
declare
  v_definition text := pg_get_viewdef('public.v_production_origin_freshness'::regclass, true);
  v_source constant text := 'FROM v_production_unified u';
  v_cte constant text := 'WITH p AS';
  v_shared constant text := 'WITH freshness_rows AS MATERIALIZED (
    SELECT origin, posted_date, annual_premium, agent_id
    FROM public.v_production_unified
    WHERE agent_id IS NOT NULL
  ), p AS';
  v_read constant text := 'FROM freshness_rows u';
  v_result text;
begin
  if strpos(v_definition, v_read) > 0 then
    return;
  end if;
  if length(v_definition) - length(replace(v_definition, v_source, '')) <> 2 * length(v_source)
    or length(v_definition) - length(replace(v_definition, v_cte, '')) <> length(v_cte) then
    raise exception 'Unexpected production origin freshness view definition';
  end if;

  v_result := replace(v_definition, v_source, v_read);
  v_result := replace(v_result, v_cte, v_shared);
  execute 'create or replace view public.v_production_origin_freshness as ' || v_result;
end;
$migration$;
