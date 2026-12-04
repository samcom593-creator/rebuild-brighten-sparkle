-- Both owner reports exclude agency-only adjustments from personal deals.
-- Use the same scope for the warning and read freshness only once per report.
do $migration$
declare
  worklist text := pg_get_functiondef('public.owner_production_worklist(date,date)'::regprocedure);
  roster text := pg_get_functiondef('public.owner_daily_roster()'::regprocedure);
  old_read constant text := $old$select 1 from public.v_production_origin_freshness where upper(verdict) in ('DARK', 'DYING')$old$;
  source_read constant text := $new$select origin, last_posted from public.v_production_origin_freshness
          where upper(verdict) in ('DARK', 'DYING') and not is_retired
            and origin is distinct from 'external_daily_gap'$new$;
  with_people constant text := 'with people as materialized (';
begin
  if strpos(worklist, '''stale_production_sources''') = 0 then
    if strpos(worklist, with_people) = 0 or strpos(worklist, 'exists (' || old_read || ')') = 0 then
      raise exception 'Unexpected owner production worklist source definition';
    end if;
    worklist := replace(worklist, with_people, 'with stale_sources as materialized (' || source_read || '), people as materialized (');
    execute replace(worklist, 'exists (' || old_read || ')', $replacement$exists (select 1 from stale_sources),
      'stale_production_sources', coalesce((select jsonb_agg(to_jsonb(s) order by s.origin) from stale_sources s), '[]'::jsonb)$replacement$);
  end if;

  if strpos(roster, source_read) = 0 then
    if strpos(roster, old_read) = 0 then raise exception 'Unexpected daily roster source definition'; end if;
    execute replace(roster, old_read, source_read);
  end if;
end;
$migration$;
