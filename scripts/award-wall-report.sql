-- psql's worker supplies the validated Phoenix edition date at $DAY.
with edition as materialized (
  select galaxy_operations.production_poster_report($DAY::date) as data
), ranked as (
  select case when (data->>'agent_count')::int > jsonb_array_length(data->'producers')
    then galaxy_operations.production_recognition_report($DAY::date, false, null)->'producers'
    else data->'producers' end as producers from edition
), opener as (
  select coalesce(m.canonical_agent_id, d.agent_id) as id, p.annual_premium as ap
  from public.v_production_canonical p join public.deals d on d.id::text = p.row_key
  left join public.v_agent_canonical_map m on m.agent_id = d.agent_id
  where p.posted_date = $DAY::date and p.origin = 'apex_native'
    and p.annual_premium > 0 and d.agent_id is not null and d.posted_at is not null
  order by d.posted_at, d.id limit 1
)
select data || jsonb_build_object('ranked', ranked.producers, 'team_deals', (
    select count(distinct c.source_key) from jsonb_to_recordset(galaxy_operations.deal_board_credits($DAY::date)) c(source_key text)
  ), 'opener', (select to_jsonb(opener) from opener),
  'saved_award_total', (select amount from galaxy_operations.production_poster_amounts where day=$DAY::date))
from edition cross join ranked;
