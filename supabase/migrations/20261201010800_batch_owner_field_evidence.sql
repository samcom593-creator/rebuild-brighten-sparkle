-- Aggregate call and disposition evidence for the visible cohort in one pass.
-- Multiple aliases with the same user ID still count each disposition once.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.owner_production_worklist(date,date)'::regprocedure);
  v_anchor constant text := '), hire_rows as (';
  v_new constant text := $grouped$), field_members as materialized (
      select c.agent_id, c.hired_at, i.member_id, i.user_id
      from cohort c join people i on i.agent_id = c.agent_id
    ), field_actors as materialized (
      select distinct agent_id, hired_at, user_id from field_members where user_id is not null
    ), field_activity as materialized (
      select agent_id, min(at_time) as first_call,
             count(*) filter (where at_time >= now() - interval '7 days')::int as calls_7d
      from (
        select m.agent_id, rm.call_started_at as at_time
        from field_members m join public.readymode_dialer_calls rm on rm.agent_id = m.member_id
        where rm.call_started_at >= m.hired_at and rm.call_started_at <= now()
        union all
        select a.agent_id, e.at
        from field_actors a join public.lead_bundle_events e on e.actor = a.user_id
        where e.action = 'status' and e.detail ->> 'status' in ('callback', 'appointment', 'sold', 'not_interested', 'do_not_call')
          and e.at >= a.hired_at and e.at <= now()
      ) signals
      group by agent_id
    ), hire_rows as ($grouped$;
  v_old constant text := $lateral$      cross join lateral (
        select min(at_time) as first_call,
               count(*) filter (where at_time >= now() - interval '7 days')::int as calls_7d
        from (
          select rm.call_started_at as at_time
          from people i join public.readymode_dialer_calls rm on rm.agent_id = i.member_id
          where i.agent_id = c.agent_id and rm.call_started_at >= c.hired_at and rm.call_started_at <= now()
          union all
          select e.at
          from public.lead_bundle_events e
          where e.actor in (select i.user_id from people i where i.agent_id = c.agent_id)
            and e.action = 'status' and e.detail ->> 'status' in ('callback', 'appointment', 'sold', 'not_interested', 'do_not_call')
            and e.at >= c.hired_at and e.at <= now()
        ) signals
      ) field$lateral$;
  v_old_count constant text := 'field.calls_7d,';
begin
  if strpos(v_definition, 'left join field_activity field on field.agent_id = c.agent_id') > 0 then
    return;
  end if;
  if length(v_definition) - length(replace(v_definition, v_anchor, '')) <> length(v_anchor)
     or length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old)
     or length(v_definition) - length(replace(v_definition, v_old_count, '')) <> length(v_old_count) then
    raise exception 'Unexpected owner field activity definition';
  end if;

  v_definition := replace(v_definition, v_anchor, v_new);
  v_definition := replace(v_definition, v_old, '      left join field_activity field on field.agent_id = c.agent_id');
  v_definition := replace(v_definition, v_old_count, 'coalesce(field.calls_7d, 0) as calls_7d,');
  execute v_definition;
end;
$migration$;
