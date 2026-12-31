-- Match fn_agent_lead_states' existing fallback expressions. Each agent's
-- lookup otherwise normalizes the entire applicant pool again.
create index if not exists partial_applications_lead_email
  on public.partial_applications (lower(btrim(email)));
create index if not exists partial_applications_lead_phone
  on public.partial_applications ((nullif(right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10), '')));
create index if not exists applications_lead_email_recent
  on public.applications (lower(btrim(email)), created_at desc)
  where coalesce(is_duplicate,false) = false;

-- The default recipient list has already passed lead_recipient_available, including the review gate.
CREATE OR REPLACE FUNCTION public.lead_assignable_agents(p_search text DEFAULT NULL::text, p_include_held boolean DEFAULT false)
 RETURNS TABLE(user_id uuid, agent_id uuid, display_name text, subagency text, is_live boolean, held_reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select * from (
    select distinct on (a.user_id)
      a.user_id, a.id as agent_id, a.display_name,
      public.fn_agent_subagency(a.id) as subagency,
      (a.onboarding_stage::text in ('live', 'in_field_training')
       or exists (select 1 from public.lead_bundle_grants g where g.user_id = a.user_id)) as is_live,
      case
        when not p_include_held then null
        when galaxy_operations.fresh_lead_allocation_paused(a.user_id) then 'Lead use review' when galaxy_operations.lead_recipient_available(a.user_id) then null
        when a.status::text = 'terminated' then 'Terminated'
        when exists (select 1 from public.lead_agent_holds h
                     where h.user_id = a.user_id and h.lifted_at is null and h.departure_confirmed) then 'Marked as left'
        when a.status::text <> 'active' or coalesce(a.is_inactive, false) or coalesce(a.is_deactivated, false) then 'Inactive'
        when coalesce(a.canonical_agent_id, a.id) <> a.id then 'Merged profile'
        else 'Hiring record closed'
      end as held_reason
    from public.agents a
    where (select public.can_view_sold_calls())
      and a.user_id is not null
      and (a.user_id is distinct from (select auth.uid()) or (select public.is_sam()))
      and not public.fn_agent_is_roster_excluded(a.id)
      and (p_include_held or (
            galaxy_operations.lead_recipient_available(a.user_id)
            and a.status = 'active'
            and coalesce(a.is_deactivated, false) = false
            and coalesce(a.is_inactive, false) = false))
      and (nullif(btrim(p_search), '') is null
           or a.display_name ilike '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
    order by a.user_id, (a.canonical_agent_id is null) desc, a.created_at
  ) t
  order by (t.held_reason is not null), t.display_name
$function$;

-- Reuse one seat evaluation for both seats and waiting payments.
CREATE OR REPLACE FUNCTION public.galaxy_owner_dialer_billing()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return (with seats as materialized (select * from galaxy_operations.dialer_seat_eval())
  select jsonb_build_object(
    'amount_cents', coalesce((select value::int from public.system_settings where key = 'galaxy_dialer_weekly_cents'), 18500),
    'cashapp_tag', coalesce((select nullif(btrim(value), '') from public.system_settings where key = 'galaxy_dialer_cashapp_tag'), null),
    'seats', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', e.user_id, 'name', e.name, 'on', e.active, 'off_reason', e.off_reason, 'day_n', e.day_n,
        'free_reason', e.free_reason, 'free_until', e.free_until, 'ip_30d', e.ip_30d, 'activation', e.activation,
        'last_sale_on', e.last_sale_on, 'streak', e.streak, 'week_start', e.week_start, 'due_at', e.due_at,
        'paid', e.paid, 'block', e.block) order by e.name)
      from seats e), '[]'::jsonb),
    'waiting', coalesce((select jsonb_agg(jsonb_build_object(
        'id', gp.id, 'user_id', gp.user_id, 'week_start', gp.week_start, 'amount_cents', gp.amount_cents,
        'cashapp_name', gp.cashapp_name, 'claimed_at', gp.claimed_at,
        'name', coalesce((select e.name from seats e where e.user_id = gp.user_id), 'Agent'))
        order by gp.claimed_at)
      from public.galaxy_dialer_payments gp where gp.status = 'claimed'), '[]'::jsonb)
  ));
end $function$;

-- Keep one rule set for the roster and for the individual card.
CREATE OR REPLACE FUNCTION galaxy_operations.free_leads_status_for(p_agent_id uuid)
 RETURNS TABLE(agent_id uuid, qualifies boolean, reason text, l30_alp numeric, tenure_days integer, days_left_in_ramp integer, needed_for_qual numeric, qualifying_threshold numeric, ramp_days integer)
 LANGUAGE sql
 STABLE SECURITY INVOKER
 SET search_path TO ''
AS $function$
with params as (
  select (now() at time zone 'America/Phoenix')::date as today, 20000.00::numeric as threshold, 30::integer as ramp_days, 7::integer as no_sale_grace
), targets as (
  select a.id, coalesce(public.fn_canonical_agent_id(a.id), a.id) as canonical_id,
    a.license_status, a.onboarding_stage::text as stage, a.stage_changed_at, a.contracted_at,
    exists (select 1 from public.vantage_producer_map vm where vm.apex_agent_id = a.id) as is_vantage,
    greatest(0, case when a.start_date is not null then p.today - a.start_date
                     when a.created_at is not null then p.today - (a.created_at at time zone 'America/Phoenix')::date else 0 end)::integer as tenure_days
  from public.agents a cross join params p
  where (p_agent_id is null or a.id=p_agent_id) and a.status = 'active' and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
    and a.id <> '00000000-0000-0000-0000-00000000a008'::uuid and not public.fn_agent_is_roster_excluded(a.id)
    and (auth.role() = 'service_role' or public.crm_can_read_agent_scope(a.id))
), production as (
  select coalesce(aliases.canonical_agent_id,v.agent_id) as canonical_id,
    count(*)::integer as policies,
    min(v.posted_date) as first_policy,
    coalesce(sum(v.annual_premium) filter (where v.posted_date between p.today - 29 and p.today), 0)::numeric as l30_alp
  from public.v_production_canonical v cross join params p
  left join public.agents aliases on aliases.id=v.agent_id
  where v.agent_id is not null
    and (p_agent_id is null or coalesce(aliases.canonical_agent_id,v.agent_id) in (select canonical_id from targets)) group by 1
), status as (
  select t.id as agent_id, t.tenure_days, p.threshold, p.ramp_days, p.no_sale_grace,
    coalesce(pr.l30_alp, 0)::numeric as l30_alp, coalesce(pr.policies, 0) as policies,
    (t.is_vantage or (t.license_status = 'licensed'
      and coalesce(t.stage, '') not in ('pre_licensed', 'training_online', 'in_field_training', 'inactive', 'applied')
      and (t.stage in ('live', 'evaluated') or coalesce(pr.policies, 0) > 0))) as is_live,
    greatest(0, p.today - coalesce(
      case when t.stage in ('live', 'evaluated') then (t.stage_changed_at at time zone 'America/Phoenix')::date end,
      pr.first_policy,
      (t.contracted_at at time zone 'America/Phoenix')::date,
      p.today - t.tenure_days))::integer as live_days
  from targets t cross join params p left join production pr on pr.canonical_id = t.canonical_id
), graded as (
  select s.*,
    (s.is_live and not (s.policies = 0 and s.live_days > s.no_sale_grace)
      and (s.live_days <= s.ramp_days or s.l30_alp >= s.threshold)) as qualifies
  from status s
)
select g.agent_id, g.qualifies,
  case
    when not g.is_live then 'Free leads start when you go live.'
    when g.policies = 0 and g.live_days > g.no_sale_grace then 'Free leads are on hold until your first policy.'
    when g.live_days <= g.ramp_days then 'First 30 days live (' || (g.ramp_days - g.live_days) || ' days left)'
    when g.qualifies then 'Qualified ($' || to_char(g.l30_alp, 'FM999,999,990') || ' in the past 30 days)'
    else '$' || to_char(greatest(0, g.threshold - g.l30_alp), 'FM999,999,990') || ' needed to unlock Free Leads ($' || to_char(g.l30_alp, 'FM999,999,990') || ' / $20K)'
  end,
  g.l30_alp, g.tenure_days,
  case when g.is_live then greatest(0, g.ramp_days - g.live_days) else 0 end,
  case when g.is_live then greatest(0::numeric, g.threshold - g.l30_alp) else null end,
  g.threshold, g.ramp_days
from graded g;
$function$;
revoke all on function galaxy_operations.free_leads_status_for(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crm_agent_free_leads_status()
 RETURNS TABLE(agent_id uuid, qualifies boolean, reason text, l30_alp numeric, tenure_days integer, days_left_in_ramp integer, needed_for_qual numeric, qualifying_threshold numeric, ramp_days integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select * from galaxy_operations.free_leads_status_for(null::uuid);
$function$;

CREATE OR REPLACE FUNCTION public.get_agent_free_leads_status(p_agent_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((
    select jsonb_build_object(
      'qualifies', s.qualifies,
      'reason', s.reason,
      'l30_alp', s.l30_alp,
      'tenure_days', s.tenure_days,
      'days_left_in_ramp', s.days_left_in_ramp,
      'needed_for_qual', s.needed_for_qual,
      'qualifying_threshold', s.qualifying_threshold,
      'ramp_days', s.ramp_days
    )
    from galaxy_operations.free_leads_status_for(p_agent_id) s
    where s.agent_id = p_agent_id
  ), jsonb_build_object('qualifies', false, 'reason', 'Agent not found or outside your team'));
$function$;
