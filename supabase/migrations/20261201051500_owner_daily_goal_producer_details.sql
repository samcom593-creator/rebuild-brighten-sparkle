-- Give the daily producer total and its drill-down the exact same eligibility.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.owner_production_worklist(date,date)'::regprocedure);
  v_count constant text := $old$
      'producers_at_goal_today', (select count(*) from producer_pace p join roster r on r.id = p.agent_id
                                  where p.deals_today >= v_goal and r.licensed and r.inactive_reason is null),$old$;
  v_select constant text := $old$
    )
    select jsonb_build_object(
      'today', v_today,$old$;
begin
  if strpos(v_definition, '''producers_at_goal'',') > 0 then
    return;
  end if;
  if length(v_definition) - length(replace(v_definition, v_count, '')) <> length(v_count)
     or length(v_definition) - length(replace(v_definition, v_select, '')) <> length(v_select) then
    raise exception 'Unexpected owner production definition';
  end if;

  execute replace(replace(v_definition, v_select, $new$
    ), daily_goal_producers as materialized (
      select p.agent_id, r.name, p.deals_today
      from producer_pace p join roster r on r.id = p.agent_id
      where p.deals_today >= v_goal and r.licensed and r.inactive_reason is null
    )
    select jsonb_build_object(
      'today', v_today,$new$), v_count, $new$
      'producers_at_goal_today', (select count(*) from daily_goal_producers),
      'producers_at_goal', coalesce((
        select jsonb_agg(to_jsonb(p) order by p.deals_today desc, p.name, p.agent_id)
        from daily_goal_producers p
      ), '[]'::jsonb),$new$);
end;
$migration$;

-- Show account setup on the hire drill-down using the portal's existing profile
-- requirement (name and mobile), plus confirmed login email.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.owner_hire_followup_roster(date,date)'::regprocedure);
  v_anchor constant text := 'f.agent_id is null as needs_followup';
begin
  if strpos(v_definition, 'end as account_state') > 0 then
    return;
  end if;
  if length(v_definition) - length(replace(v_definition, v_anchor, '')) <> length(v_anchor) then
    raise exception 'Unexpected owner hire follow-up definition';
  end if;

  execute replace(v_definition, v_anchor, $new$f.agent_id is null as needs_followup,
             case
               when a.user_id is null then 'no_login'
               when not exists (select 1 from auth.users u where u.id = a.user_id and u.email_confirmed_at is not null)
                 then 'email_pending'
               when exists (select 1 from public.profiles p
                            where (p.user_id = a.user_id or p.id = a.profile_id)
                              and nullif(btrim(p.full_name), '') is not null
                              and nullif(btrim(p.phone), '') is not null)
                 then 'complete'
               else 'profile_pending'
             end as account_state$new$);
end;
$migration$;
