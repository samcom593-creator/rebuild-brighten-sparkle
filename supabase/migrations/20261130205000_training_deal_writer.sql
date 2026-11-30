-- Manager assignments authorize deal entry and must come from staff or
-- an existing trusted provisioning function, never from an agent self-edit.
create or replace function public.fn_guard_deal_manager_assignment()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin')
    or public.has_role(auth.uid(), 'admin'::public.app_role) then
    return new;
  end if;
  if new.manager_id is distinct from old.manager_id then
    raise exception 'Manager assignments require an authorized administrator.' using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke all on function public.fn_guard_deal_manager_assignment() from public, anon, authenticated, service_role;
drop trigger if exists a_guard_deal_manager_assignment on public.agents;
create trigger a_guard_deal_manager_assignment
before update of manager_id on public.agents
for each row execute function public.fn_guard_deal_manager_assignment();

-- Either member of an assigned training pair may record a policy for the
-- actual writer. The existing ledger credits the writer and audits the poster.
create or replace function public.my_training_deal_writers()
returns table(id uuid, display_name text, is_assigned_manager boolean)
language sql
stable
security definer
set search_path = ''
as $function$
  with actor as (
    select a.id, a.manager_id
    from public.agents a
    where a.user_id = auth.uid()
    order by a.created_at
    limit 1
  ), pair as (
    select actor.id as trainee_id, manager.id as manager_id, manager.id as writer_id, true as is_manager
    from actor join public.agents manager on manager.id = actor.manager_id
    union all
    select trainee.id, actor.id, trainee.id, false
    from actor join public.agents trainee on trainee.manager_id = actor.id
  )
  select writer.id, writer.display_name, pair.is_manager
  from pair
  join public.v_agent_training_stage training on training.agent_id = pair.trainee_id
  join public.agents trainee on trainee.id = pair.trainee_id
  join public.agents manager on manager.id = pair.manager_id
  join public.agents writer on writer.id = pair.writer_id
  where training.stage in ('test', 'classroom', 'field')
    and trainee.status = 'active'
    and manager.status = 'active'
    and not coalesce(trainee.is_inactive, false)
    and not coalesce(trainee.is_deactivated, false)
    and not coalesce(manager.is_inactive, false)
    and not coalesce(manager.is_deactivated, false)
    and not public.fn_agent_is_roster_excluded(trainee.id)
    and not public.fn_agent_is_roster_excluded(manager.id)
    and not public.fn_user_login_blocked(trainee.user_id)
    and not public.fn_user_is_suspended(trainee.user_id)
    and not public.fn_user_login_blocked(manager.user_id)
    and not public.fn_user_is_suspended(manager.user_id)
  order by pair.is_manager desc, writer.display_name, writer.id;
$function$;

revoke all on function public.my_training_deal_writers() from public, anon, authenticated, service_role;
grant execute on function public.my_training_deal_writers() to authenticated;

-- Keep the coverage, duplicate and ledger stages on the same writer rule.
-- Fail the migration if an upstream rewrite changes one of these gates.
do $migration$
declare
  signature regprocedure;
  definition text;
  gate text;
  permitted constant text := 'exists (select 1 from public.my_training_deal_writers() w where w.id = %s)';
  writer_variable text;
  replay_start int;
  replay_end int;
  replay_block text;
  replay_anchor constant text := '  select a.id into v_own from public.agents';
  duplicate_anchor constant text := E'    if found then\n      return jsonb_build_object(';
  duplicate_gate constant text := $gate$    if found then
      if v_existing.submitted_by_user_id is distinct from v_user_id
        and not public.apex_can_read_agent(v_agent_id) then
        raise exception 'A deal with this application or policy number already exists' using errcode = '23505';
      end if;
      return jsonb_build_object($gate$;
begin
  foreach signature in array array[
    'public.submit_apex_deal_without_pipeline_attribution(uuid,jsonb,uuid)'::regprocedure,
    'public.submit_apex_deal_before_coverage_review(uuid,jsonb,uuid)'::regprocedure,
    'public.submit_apex_deal_ledger_impl(uuid,jsonb,uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(signature);
    writer_variable := case when signature::text like '%without_pipeline_attribution%' then 'v_agent' else 'v_agent_id' end;
    gate := case when writer_variable = 'v_agent' then
      'public.apex_has_any_role(array[''manager'']) and public.apex_can_read_agent(v_agent)'
    else
      E'public.apex_has_any_role(array[''manager''])\n         and public.apex_can_read_agent(v_agent_id)'
    end;
    if strpos(definition, 'public.my_training_deal_writers()') = 0 then
      if strpos(definition, gate) = 0 then
        raise exception 'Writing-agent authorization changed in %', signature;
      end if;
      definition := replace(
        definition,
        gate,
        format('(%s) or %s', gate, format(permitted, writer_variable))
      );
      if writer_variable = 'v_agent' then
        -- A saved receipt belongs to the authenticated poster even after
        -- they graduate or change managers. It does not authorize a new post.
        replay_start := strpos(definition, '  -- Existing receipts are still receipts');
        replay_end := strpos(definition, E'  begin\n    v_carrier :=');
        if replay_start = 0 or replay_end <= replay_start or strpos(definition, replay_anchor) = 0 then
          raise exception 'Writing-agent receipt path changed in %', signature;
        end if;
        replay_block := substring(definition from replay_start for replay_end - replay_start);
        definition := replace(definition, replay_block, '');
        replay_block := replace(replay_block, 'submit_apex_deal_before_coverage_review', 'submit_apex_deal_ledger_impl');
        definition := replace(definition, replay_anchor, replay_block || replay_anchor);
      elsif signature::text like '%before_coverage_review%' then
        if strpos(definition, duplicate_anchor) = 0 then
          raise exception 'Writing-agent duplicate receipt path changed in %', signature;
        end if;
        definition := replace(definition, duplicate_anchor, duplicate_gate);
      end if;
      execute definition;
    end if;
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
