-- A date-specific agency target leaves the normal target intact.
insert into public.system_settings (key, value)
values ('production_goal_daily:2026-12-01', '16000')
on conflict (key) do update set value=excluded.value;

-- Count the existing verified hire records across all agency legs.
create function galaxy_operations.agency_daily_production_goal(p_day date)
returns table(base_ap numeric, hire_bonus_ap numeric, verified_hires bigint)
language sql stable set search_path=public as $fn$
  select coalesce((select value::numeric from public.system_settings
    where key in ('production_goal_daily:' || p_day::text, 'production_goal_daily')
    order by (key = 'production_goal_daily') asc limit 1), 14000),
    count(*) * 1000::numeric,
    count(*)
  from galaxy_operations.verified_agent_hire_dates
  where hire_day=p_day;
$fn$;
revoke all on function galaxy_operations.agency_daily_production_goal(date) from public, anon, authenticated;

do $migration$
declare
  daily text := pg_get_functiondef('public.fn_daily_standard()'::regprocedure);
  targets text := pg_get_functiondef('public.get_daily_production_targets(text)'::regprocedure);
  momentum text := pg_get_functiondef('public.get_my_agent_momentum()'::regprocedure);
  daily_anchor text := $sql$v_ap_goal numeric := coalesce((select value::numeric from system_settings where key = 'production_goal_daily'), 14000);$sql$;
  target_anchor text := $sql$v_agency numeric := coalesce((select value::numeric from public.system_settings where key='production_goal_daily'),14000);$sql$;
  goals_json text := $sql$'goals', jsonb_build_object('ap_per_day', v_ap_goal,$sql$;
  target_json text := $sql$'target_ap',v_agency,$sql$;
  momentum_anchor text := $sql$'agency_ap_goal', coalesce((select value::numeric from public.system_settings where key = 'production_goal_daily'),16000),$sql$;
begin
  if strpos(daily, daily_anchor)=0 or strpos(daily,goals_json)=0
    or strpos(targets,target_anchor)=0 or strpos(targets,target_json)=0 or strpos(momentum,momentum_anchor)=0 then
    raise exception 'Unexpected goal definition';
  end if;
  daily := replace(daily,daily_anchor,daily_anchor || $sql$
  v_day_goal record;
  v_month_ap_goal numeric := v_ap_goal;
  $sql$);
  daily := replace(daily,'  select count(*) filter (where d::date <= v_today)', $sql$
  select * into v_day_goal from galaxy_operations.agency_daily_production_goal(v_today);
  v_ap_goal := v_day_goal.base_ap + v_day_goal.hire_bonus_ap;
  select count(*) filter (where d::date <= v_today)$sql$);
  daily := replace(daily,goals_json,$sql$'goals', jsonb_build_object('ap_per_day', v_ap_goal,
    'base_ap_per_day',v_day_goal.base_ap, 'hire_premium_bonus',v_day_goal.hire_bonus_ap,$sql$);
  execute replace(daily,'v_ap_goal * v_biz_elapsed','v_month_ap_goal * v_biz_elapsed');

  targets := replace(targets,target_anchor,$sql$v_agency numeric;
  v_day_goal record;$sql$);
  targets := replace(targets,$sql$  if p_scope='agency' then
    return$sql$,$sql$  if p_scope='agency' then
    select * into v_day_goal from galaxy_operations.agency_daily_production_goal(v_today);
    v_agency := v_day_goal.base_ap + v_day_goal.hire_bonus_ap;
    return$sql$);
  execute replace(targets,target_json,$sql$'target_ap',v_agency,
      'base_target_ap',v_day_goal.base_ap,'hire_premium_bonus',v_day_goal.hire_bonus_ap,$sql$);
  execute replace(momentum,momentum_anchor,$sql$'agency_ap_goal', (select g.base_ap+g.hire_bonus_ap
    from galaxy_operations.agency_daily_production_goal(v_today) g),$sql$);
end;
$migration$;

-- A designated principal can have merged legacy agent rows. Resolve the canonical
-- active principal and fail closed if the NPN points to more than one identity.
create function galaxy_operations.ethos_direct_principal_agent()
returns uuid language sql stable set search_path=public as $fn$
  select case when count(distinct a.id)=1 then (array_agg(distinct a.id))[1] end
  from public.agents registered
  left join public.v_agent_canonical_map m on m.agent_id=registered.id
  join public.agents a on a.id=coalesce(m.canonical_agent_id,registered.id)
  where registered.nipr_number=public.fn_ethos_principal_npn()
    and a.status='active' and not coalesce(a.is_deactivated,false)
    and not coalesce(a.is_inactive,false) and coalesce(a.is_manager,false);
$fn$;
revoke all on function galaxy_operations.ethos_direct_principal_agent() from public, anon, authenticated;

-- The same verified roster route serves both the automated sweep and the roster's
-- Add to sheet button. A legitimate recorded manager beats the principal fallback.
-- Preserve the normal path for manager-initiated applications and new hires.
do $migration$
declare
  request_def text := pg_get_functiondef('public.submit_downline_contracting(jsonb,boolean)'::regprocedure);
  sweep text := pg_get_functiondef('public.fn_contracting_ethos_autosubmit(boolean)'::regprocedure);
  board text := pg_get_functiondef('public.my_contracting_downlines()'::regprocedure);
  variables text := 'v_upline uuid; v_upline_name text; v_upline_npn text;';
  route text := $sql$v_upline := coalesce(nullif(p->>'upline_agent_id', '')::uuid, v_actor);$sql$;
  route_scope text := 'if v_upline <> v_actor and not v_admin and not v_service and not public.fn_contracting_scope_ok(v_upline) then';
  approval_note text := $sql$'MP-304 ' || v_source || ' by '$sql$;
  principal text := '(select id from public.agents where nipr_number = public.fn_ethos_principal_npn() limit 1)';
  payload text := $sql$'source', 'ethos_autosubmit', 'request_type', 'contracting'$sql$;
  state_note text := 'ik.status, d.state, d.last_error_redacted, d.delivered_at';
  delivery_join text := $sql$left join public.contracting_intake_deliveries d on d.intake_id = ik.id and d.destination = 'ethos_sheet'$sql$;
begin
  if strpos(request_def, variables)=0 or strpos(request_def, route)=0
    or strpos(request_def, route_scope)=0 or strpos(request_def,approval_note)=0
    or strpos(sweep,principal)=0 or strpos(sweep,payload)=0
    or strpos(board,state_note)=0 or strpos(board,delivery_join)=0 then
    raise exception 'Unexpected Ethos routing definition';
  end if;

  request_def := replace(request_def,variables,variables || $sql$
  v_roster_agent uuid;
  v_direct_referral boolean := false;
  $sql$);
  request_def := replace(request_def,route,$sql$
  v_roster_agent := nullif(p->>'roster_agent_id','')::uuid;
  if v_roster_agent is not null then
    select a.manager_id into v_upline
    from public.agents a
    where a.id=v_roster_agent and a.status='active'
      and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and (v_admin or v_service or public.fn_contracting_scope_ok(a.id))
      and (
        nullif(regexp_replace(coalesce(a.nipr_number,''),'\D','','g'),'')=v_npn
        or (nullif(btrim(a.nipr_number),'') is null and exists (
          select 1 from public.contracting_intakes ci where ci.agent_id=a.id and ci.npn=v_npn
        ))
      );
    if not found then
      return jsonb_build_object('ok',false,'verdict','needs_fix','field','npn',
        'message','Check the roster agent and NPN before sending the request.');
    end if;
    if v_upline is null then
      v_upline := galaxy_operations.ethos_direct_principal_agent();
      v_direct_referral := v_upline is not null;
    end if;
  else
    v_upline := coalesce(nullif(p->>'upline_agent_id', '')::uuid, v_actor);
  end if;$sql$);
  request_def := replace(request_def,route_scope,'if not v_direct_referral and ' || substr(route_scope,4));
  execute replace(request_def,approval_note,
    $sql$case when v_direct_referral then 'Direct referral · ' else '' end || $sql$ || approval_note);

  sweep := replace(sweep,principal,'galaxy_operations.ethos_direct_principal_agent()');
  execute replace(sweep,payload,payload || $sql$, 'roster_agent_id', r.agent_id$sql$);

  board := replace(board,state_note,$sql$ik.status, d.state,
    case when approval.note like 'Direct referral · MP-304 %'
      then concat_ws(' · ', 'Direct referral', nullif(d.last_error_redacted, ''))
      else d.last_error_redacted end, d.delivered_at$sql$);
  execute replace(board,delivery_join,
    delivery_join || E'
  left join public.contracting_ethos_approvals approval on approval.intake_id = ik.id');
end;
$migration$;
