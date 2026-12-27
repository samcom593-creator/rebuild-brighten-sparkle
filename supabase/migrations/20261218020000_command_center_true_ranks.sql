-- The agent dashboard told agents they were #1 in the agency and #1 on their team.
--
-- v_agent_command_center ranks every agent by month and week premium, but it read
-- v_production_canonical as the signed-in agent, and that view only shows an agent their own
-- deals. Everyone else counted as $0, so each agent ranked first. Measured 2026-12-18 on prod,
-- read only, the same view as the owner vs as each agent: 18 of 20 agents read a wrong rank
-- (true #2 to #17 shown as #1); every other column matched the owner's row exactly.
-- The same per-deal permission check also made each agent read 0.9s to 4.3s (owner: ~240ms).
--
-- fn_command_center_production works out deals, premium, commission and ranks for the whole
-- agency as the owner, then returns only the caller's own canonical row (the owner gets every
-- row). That is the row the view already gave each agent, with the right rank. No one sees
-- another agent's numbers, from the view or by calling the function directly.
--
-- activity_state now counts days in Phoenix, like the production dates it compares. It used the
-- server's UTC date, so from 5pm Phoenix an agent who dialed that day read 'active_recent'.
create or replace function public.fn_command_center_production()
returns table (
  agent_id uuid,
  deals_today integer,
  deals_wtd integer,
  deals_mtd integer,
  deals_30d integer,
  deals_30_60d integer,
  ap_wtd numeric,
  ap_mtd numeric,
  ap_30d numeric,
  ap_30_60d numeric,
  commission_lifetime_cents integer,
  chargebacks integer,
  lapses integer,
  rank_agency_mtd integer,
  rank_agency_wtd integer,
  rank_team_mtd integer
)
language sql
stable
security definer
set search_path = public
as $$
  with dp as (
    select ids.agent_id,
      coalesce(c.deals_today, 0) as deals_today,
      coalesce(c.deals_wtd, 0) as deals_wtd,
      coalesce(c.deals_mtd, 0) as deals_mtd,
      coalesce(c.deals_30d, 0) as deals_30d,
      coalesce(c.deals_30_60d, 0) as deals_30_60d,
      coalesce(c.ap_wtd, 0::numeric) as ap_wtd,
      coalesce(c.ap_mtd, 0::numeric) as ap_mtd,
      coalesce(c.ap_30d, 0::numeric) as ap_30d,
      coalesce(c.ap_30_60d, 0::numeric) as ap_30_60d,
      coalesce(q.commission_lifetime_cents, 0) as commission_lifetime_cents,
      coalesce(q.chargebacks, 0) as chargebacks,
      coalesce(q.lapses, 0) as lapses
    from (select distinct coalesce(cm.canonical_agent_id, a_1.id) as agent_id
          from public.agents a_1
          left join public.v_agent_canonical_map cm on cm.agent_id = a_1.id) ids
    left join (
      select coalesce(cm.canonical_agent_id, pc.agent_id) as agent_id,
        count(*) filter (where pc.posted_date = (now() at time zone 'America/Phoenix')::date)::integer as deals_today,
        count(*) filter (where pc.posted_date >= date_trunc('week', (now() at time zone 'America/Phoenix')::date::timestamp without time zone)::date)::integer as deals_wtd,
        count(*) filter (where pc.posted_date >= date_trunc('month', (now() at time zone 'America/Phoenix')::date::timestamp without time zone)::date)::integer as deals_mtd,
        count(*) filter (where pc.posted_date >= ((now() at time zone 'America/Phoenix')::date - 30))::integer as deals_30d,
        count(*) filter (where pc.posted_date >= ((now() at time zone 'America/Phoenix')::date - 60) and pc.posted_date < ((now() at time zone 'America/Phoenix')::date - 30))::integer as deals_30_60d,
        sum(pc.annual_premium) filter (where pc.posted_date >= date_trunc('week', (now() at time zone 'America/Phoenix')::date::timestamp without time zone)::date) as ap_wtd,
        sum(pc.annual_premium) filter (where pc.posted_date >= date_trunc('month', (now() at time zone 'America/Phoenix')::date::timestamp without time zone)::date) as ap_mtd,
        sum(pc.annual_premium) filter (where pc.posted_date >= ((now() at time zone 'America/Phoenix')::date - 30)) as ap_30d,
        sum(pc.annual_premium) filter (where pc.posted_date >= ((now() at time zone 'America/Phoenix')::date - 60) and pc.posted_date < ((now() at time zone 'America/Phoenix')::date - 30)) as ap_30_60d
      from public.v_production_canonical pc
      left join public.v_agent_canonical_map cm on cm.agent_id = pc.agent_id
      where pc.agent_id is not null
      group by coalesce(cm.canonical_agent_id, pc.agent_id)
    ) c on c.agent_id = ids.agent_id
    left join (
      select coalesce(cm.canonical_agent_id, d.agent_id) as agent_id,
        coalesce(sum(d.commission_cents), 0::bigint)::integer as commission_lifetime_cents,
        sum(case when d.chargeback_status = any (array['chargeback'::text, 'charged_back'::text]) then 1 else 0 end)::integer as chargebacks,
        sum(case when d.status = 'lapsed'::text then 1 else 0 end)::integer as lapses
      from public.deals d
      left join public.v_agent_canonical_map cm on cm.agent_id = d.agent_id
      where d.agent_id is not null
      group by coalesce(cm.canonical_agent_id, d.agent_id)
    ) q on q.agent_id = ids.agent_id
  ), ranks as (
    select dp.agent_id,
      rank() over (order by dp.ap_mtd desc nulls last)::integer as rank_agency_mtd,
      rank() over (order by dp.ap_wtd desc nulls last)::integer as rank_agency_wtd
    from dp
  ), team_ranks as (
    select a_1.id as agent_id,
      rank() over (partition by a_1.manager_id order by coalesce(dp.ap_mtd, 0::numeric) desc)::integer as rank_team_mtd
    from public.agents a_1
    left join dp on dp.agent_id = a_1.id
    where a_1.canonical_agent_id is null
  )
  select coalesce(dp.agent_id, tr.agent_id),
    dp.deals_today, dp.deals_wtd, dp.deals_mtd, dp.deals_30d, dp.deals_30_60d,
    dp.ap_wtd, dp.ap_mtd, dp.ap_30d, dp.ap_30_60d,
    dp.commission_lifetime_cents, dp.chargebacks, dp.lapses,
    r.rank_agency_mtd, r.rank_agency_wtd, tr.rank_team_mtd
  from dp
  left join ranks r on r.agent_id = dp.agent_id
  full join team_ranks tr on tr.agent_id = dp.agent_id
  where public.is_owner()
     or coalesce(dp.agent_id, tr.agent_id) in (
          select coalesce(me.canonical_agent_id, me.id)
          from public.agents me
          where me.user_id = auth.uid());
$$;

revoke all on function public.fn_command_center_production() from public, anon;
grant execute on function public.fn_command_center_production() to authenticated, service_role;

-- Same columns, same order and types. Only where deals, premium and ranks come from changes.
create or replace view public.v_agent_command_center as
select agent_id, user_id, agent_code, display_name, full_name, email, agent_status, onboarding_stage,
  license_status, manager_id, manager_name, is_presenting, deals_today, deals_wtd, deals_mtd, deals_30d,
  ap_wtd, ap_mtd, ap_30d, commission_lifetime_cents, chargebacks, lapses, presentations_today,
  presentations_wtd, presentations_mtd, hours_called_today, hours_called_wtd, hours_called_mtd,
  last_production_date, apps_assigned, apps_open, apps_new_7d, apps_needing_contact, close_rate_mtd_pct,
  ap_trend_pct, rank_agency_mtd, rank_agency_wtd, rank_team_mtd, activity_state, next_action
from (
  with dp as (
    select * from public.fn_command_center_production()
  ), prod as (
    select coalesce(cm.canonical_agent_id, dpr.agent_id) as agent_id,
      sum(case when dpr.production_date = (now() at time zone 'America/Phoenix')::date then dpr.presentations else 0 end)::integer as pres_today,
      sum(case when dpr.production_date >= date_trunc('week', (now() at time zone 'America/Phoenix')::date::timestamp with time zone)::date then dpr.presentations else 0 end)::integer as pres_wtd,
      sum(case when dpr.production_date >= date_trunc('month', (now() at time zone 'America/Phoenix')::date::timestamp with time zone)::date then dpr.presentations else 0 end)::integer as pres_mtd,
      sum(case when dpr.production_date = (now() at time zone 'America/Phoenix')::date then dpr.hours_called else 0::numeric end) as hours_today,
      sum(case when dpr.production_date >= date_trunc('week', (now() at time zone 'America/Phoenix')::date::timestamp with time zone)::date then dpr.hours_called else 0::numeric end) as hours_wtd,
      sum(case when dpr.production_date >= date_trunc('month', (now() at time zone 'America/Phoenix')::date::timestamp with time zone)::date then dpr.hours_called else 0::numeric end) as hours_mtd,
      max(dpr.production_date) as last_production_date,
      sum(case when dpr.production_date >= ((now() at time zone 'America/Phoenix')::date - '14 days'::interval) then dpr.deals_closed else 0 end)::integer as deals_closed_14d
    from public.daily_production dpr
    left join public.v_agent_canonical_map cm on cm.agent_id = dpr.agent_id
    group by coalesce(cm.canonical_agent_id, dpr.agent_id)
  ), apps as (
    select coalesce(cm.canonical_agent_id, applications.assigned_agent_id) as agent_id,
      count(*)::integer as apps_assigned,
      count(*) filter (where (applications.status <> all (array['approved'::application_status, 'rejected'::application_status])) and applications.terminated_at is null)::integer as apps_open,
      count(*) filter (where applications.created_at >= (now() - '7 days'::interval))::integer as apps_new_7d,
      count(*) filter (where applications.last_contacted_at is null or applications.last_contacted_at < (now() - '24:00:00'::interval))::integer as apps_needing_contact
    from public.v_applications_real applications
    left join public.v_agent_canonical_map cm on cm.agent_id = applications.assigned_agent_id
    where applications.assigned_agent_id is not null
    group by coalesce(cm.canonical_agent_id, applications.assigned_agent_id)
  )
  select a.id as agent_id,
    a.user_id,
    a.agent_code,
    a.display_name,
    p.full_name,
    p.email,
    a.status::text as agent_status,
    a.onboarding_stage::text as onboarding_stage,
    a.license_status::text as license_status,
    a.manager_id,
    mgr.display_name as manager_name,
    a.is_presenting,
    coalesce(dp.deals_today, 0) as deals_today,
    coalesce(dp.deals_wtd, 0) as deals_wtd,
    coalesce(dp.deals_mtd, 0) as deals_mtd,
    coalesce(dp.deals_30d, 0) as deals_30d,
    coalesce(dp.ap_wtd, 0::numeric) as ap_wtd,
    coalesce(dp.ap_mtd, 0::numeric) as ap_mtd,
    coalesce(dp.ap_30d, 0::numeric) as ap_30d,
    coalesce(dp.commission_lifetime_cents, 0) as commission_lifetime_cents,
    coalesce(dp.chargebacks, 0) as chargebacks,
    coalesce(dp.lapses, 0) as lapses,
    coalesce(prod.pres_today, 0) as presentations_today,
    coalesce(prod.pres_wtd, 0) as presentations_wtd,
    coalesce(prod.pres_mtd, 0) as presentations_mtd,
    coalesce(prod.hours_today, 0::numeric) as hours_called_today,
    coalesce(prod.hours_wtd, 0::numeric) as hours_called_wtd,
    coalesce(prod.hours_mtd, 0::numeric) as hours_called_mtd,
    prod.last_production_date,
    coalesce(apps.apps_assigned, 0) as apps_assigned,
    coalesce(apps.apps_open, 0) as apps_open,
    coalesce(apps.apps_new_7d, 0) as apps_new_7d,
    coalesce(apps.apps_needing_contact, 0) as apps_needing_contact,
    case when coalesce(prod.pres_mtd, 0) > 0 then round(coalesce(dp.deals_mtd, 0)::numeric / prod.pres_mtd::numeric * 100::numeric, 1) else null::numeric end as close_rate_mtd_pct,
    case when coalesce(dp.ap_30_60d, 0::numeric) > 0::numeric then round((coalesce(dp.ap_30d, 0::numeric) - dp.ap_30_60d) / dp.ap_30_60d * 100::numeric, 1) else null::numeric end as ap_trend_pct,
    dp.rank_agency_mtd,
    dp.rank_agency_wtd,
    dp.rank_team_mtd,
    case
      when prod.last_production_date is null then 'never_dialed'::text
      when prod.last_production_date = (now() at time zone 'America/Phoenix')::date then 'active_today'::text
      when prod.last_production_date >= ((now() at time zone 'America/Phoenix')::date - '2 days'::interval) then 'active_recent'::text
      when prod.last_production_date >= ((now() at time zone 'America/Phoenix')::date - '7 days'::interval) then 'slipping'::text
      else 'inactive_warning'::text
    end as activity_state,
    case
      when a.onboarding_stage = 'pre_licensed'::onboarding_stage then 'Complete licensing course'::text
      when coalesce(apps.apps_needing_contact, 0) > 0 then ('Contact '::text || apps.apps_needing_contact) || ' applicants'::text
      when coalesce(prod.pres_today, 0) = 0 and a.status = 'active'::agent_status then 'Get on the phones'::text
      else 'On track'::text
    end as next_action
  from public.agents a
  left join public.profiles p on p.id = a.profile_id
  left join public.agents mgr on mgr.id = a.manager_id
  left join dp on dp.agent_id = a.id
  left join prod on prod.agent_id = a.id
  left join apps on apps.agent_id = a.id
  where a.is_deactivated is not true and a.canonical_agent_id is null
) t
where is_owner() or agent_id in (
  select coalesce(me.canonical_agent_id, me.id) as id
  from public.agents me
  where me.user_id = auth.uid());
