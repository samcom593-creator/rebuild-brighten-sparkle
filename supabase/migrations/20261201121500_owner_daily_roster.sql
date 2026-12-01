-- Keep the daily owner corner independent of the slower milestones report.
create or replace function public.owner_daily_roster()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_hires jsonb;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;

  v_hires := public.owner_hire_followup_roster(v_today - 6, v_today) -> 'hires';

  return (
    with posted as materialized (
      select coalesce(m.canonical_agent_id, p.agent_id) as agent_id,
             count(*) filter (where p.posted_date = v_today)::integer as deals_today,
             max(p.posted_date) as last_deal
      from public.v_production_canonical p
      left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
      where p.posted_date between v_today - 29 and v_today
        and p.origin is distinct from 'external_daily_gap'
      group by 1
    )
    select jsonb_build_object(
      'today', v_today,
      'deals_goal', greatest(1, coalesce((select value::integer from public.system_settings where key = 'producer_deal_goal_daily'), 2)),
      'hires_goal', greatest(1, coalesce((select value::integer from public.system_settings where key = 'hire_goal_daily'), 2)),
      'production_degraded', exists (select 1 from public.v_production_origin_freshness where upper(verdict) in ('DARK', 'DYING')),
      'hires', coalesce((
        select jsonb_agg(jsonb_build_object(
          'agent_id', a.id, 'name', h ->> 'name', 'hire_day', h ->> 'hire_day',
          'licensed', (h ->> 'licensed')::boolean,
          'active', (h ->> 'active')::boolean,
          'account_state', h ->> 'account_state',
          'has_starter_leads', exists (
            select 1 from public.lead_bundle_grants g where g.user_id = a.user_id and g.revoked_at is null
          )
        ) order by h ->> 'hire_day' desc, h ->> 'name', a.id)
        from jsonb_array_elements(v_hires) as h
        join public.agents a on a.id = (h ->> 'agent_id')::uuid
      ), '[]'::jsonb),
      'producers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'agent_id', a.id, 'name', coalesce(nullif(btrim(a.display_name), ''), 'Unnamed agent'),
          'deals_today', p.deals_today, 'last_deal', p.last_deal
        ) order by p.deals_today, p.last_deal desc, a.display_name, a.id)
        from posted p
        join public.agents a on a.id = p.agent_id
        where (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
          and coalesce(a.account_mode, 'agent') = 'agent'
          and a.status::text in ('active', 'pending')
          and not coalesce(a.is_inactive, false)
          and not coalesce(a.is_deactivated, false)
          and not public.is_placeholder_agent(a.agent_code, a.user_id)
          and not public.fn_agent_is_roster_excluded(a.id)
          and not public.fn_agent_is_suspended(a.id)
      ), '[]'::jsonb)
    )
  );
end;
$fn$;

revoke all on function public.owner_daily_roster() from public, anon, authenticated;
grant execute on function public.owner_daily_roster() to authenticated;
