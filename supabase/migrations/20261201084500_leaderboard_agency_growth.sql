-- The growth board aggregates agency branches. It returns no application or contact records.
create or replace function public.leaderboard_agency_growth(p_start timestamptz, p_end timestamptz)
returns table (
  agency_id uuid,
  agency_name text,
  rank integer,
  prior_rank integer,
  recruits bigint,
  direct_count bigint,
  indirect_count bigint,
  hires bigint,
  direct_hires bigint,
  referrals bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $growth$
declare
  v_admin boolean := public.apex_is_admin();
  v_viewer uuid;
  v_prior_start timestamptz;
begin
  if auth.uid() is null or not public.leaderboard_viewer_is_teammate() then
    raise exception 'Growth leaderboard requires an active team account' using errcode = '42501';
  end if;

  if not v_admin then
    select coalesce(m.canonical_agent_id, a.id)
      into v_viewer
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id = a.id
     where a.user_id = auth.uid() and a.status = 'active'
       and not coalesce(a.is_deactivated, false)
       and (coalesce(a.is_manager, false) or a.account_mode in ('manager', 'agency_owner')
         or public.apex_has_any_role(array['manager','agency_owner']))
     order by (a.id = coalesce(m.canonical_agent_id, a.id)) desc, a.id
     limit 1;
    if v_viewer is null then
      raise exception 'Growth leaderboard requires a manager account' using errcode = '42501';
    end if;
  end if;

  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end <= p_start or p_end - p_start > interval '63 days' then
    raise exception 'Select a date range of up to 62 days' using errcode = '22023';
  end if;

  v_prior_start := ((p_start at time zone 'America/Chicago') -
      ((p_end at time zone 'America/Chicago') - (p_start at time zone 'America/Chicago'))) at time zone 'America/Chicago';

  return query
  with roster as materialized (
    select a.id, case when a.display_name not like '%@%' then nullif(btrim(a.display_name), '') end as name,
           a.account_mode, a.is_manager, a.user_id,
           a.status = 'active' and not coalesce(a.is_deactivated, false) as active
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
    where a.id = coalesce(m.canonical_agent_id, a.id)
  ),
  leaders as materialized (
    select r.id, r.name, r.account_mode
    from roster r
    where r.active and r.name is not null and (
      r.id = v_viewer
      or (v_admin and r.user_id = auth.uid())
      or ((coalesce(r.is_manager, false) or r.account_mode in ('manager', 'agency_owner'))
        and (v_admin or exists (
          select 1 from public.mv_hierarchy_hops h where h.root = v_viewer and h.member = r.id
        )))
    )
  ),
  candidates as (
    select l.id as root, l.id as member, 0 as depth, l.account_mode from leaders l
    union all
    select l.id, h.member, h.depth, l.account_mode
    from leaders l
    join public.mv_hierarchy_hops h on h.root = l.id
  ),
  membership as materialized (
    -- A designated agency owns its branch. Managers fill gaps outside those branches.
    select distinct on (c.member) c.member, c.root, c.depth
    from candidates c
    order by c.member, (c.account_mode = 'agency_owner') desc nulls last, c.depth, c.root
  ),
  downlines as (
    select m.root,
      count(*) filter (where m.depth = 1 and r.active) as direct_count,
      count(*) filter (where m.depth > 1 and r.active) as indirect_count
    from membership m join roster r on r.id = m.member
    group by m.root
  ),
  attributed as (
    select a.created_at, rm.root as recruit_root
    from public.v_recruit_funnel_applications fa
    join public.applications a on a.id = fa.application_id
    left join public.v_agent_canonical_map rc
      on rc.agent_id = coalesce(a.referral_recruiter_id, a.referral_manager_id, a.recruiter_id, a.assigned_agent_id)
    left join membership rm
      on rm.member = coalesce(rc.canonical_agent_id, a.referral_recruiter_id, a.referral_manager_id, a.recruiter_id, a.assigned_agent_id)
    where a.created_at >= v_prior_start and a.created_at < p_end and a.terminated_at is null
  ),
  apps as (
    select a.recruit_root as root,
      count(*) filter (where a.created_at >= p_start) as current_count,
      count(*) filter (where a.created_at < p_start) as prior_count
    from attributed a where a.recruit_root is not null
    group by a.recruit_root
  ),
  referred as (
    select m.root,
      count(distinct f.referral_id) filter (where f.created_at >= p_start) as current_count,
      count(distinct f.referral_id) filter (where f.created_at < p_start) as prior_count
    from public.v_agent_referrals f
    left join public.v_agent_canonical_map c on c.agent_id = f.referrer_agent_id
    join membership m on m.member = coalesce(c.canonical_agent_id, f.referrer_agent_id)
    where f.created_at >= v_prior_start and f.created_at < p_end
    group by m.root
  ),
  hired as (
    select m.root,
      count(*) filter (where h.hired_at >= p_start) as current_count,
      count(*) filter (where h.hired_at < p_start) as prior_count,
      count(*) filter (where h.hired_at >= p_start and m.depth = 1) as direct_count
    from galaxy_operations.verified_agent_hire_dates h
    join membership m on m.member = h.agent_id and m.depth > 0
    where h.hired_at >= v_prior_start and h.hired_at < p_end
    group by m.root
  ),
  totals as (
    select l.id, l.name,
      coalesce(a.current_count, 0) as a_current,
      coalesce(a.prior_count, 0) as a_prior,
      coalesce(h.current_count, 0) as h_current,
      coalesce(h.prior_count, 0) as h_prior,
      coalesce(h.direct_count, 0) as h_direct,
      coalesce(f.current_count, 0) as f_current,
      coalesce(f.prior_count, 0) as f_prior,
      coalesce(d.direct_count, 0) as d_direct,
      coalesce(d.indirect_count, 0) as d_indirect
    from leaders l
    left join downlines d on d.root = l.id
    left join apps a on a.root = l.id
    left join hired h on h.root = l.id
    left join referred f on f.root = l.id
  ),
  current_board as (
    select t.*, row_number() over (order by t.a_current desc, t.h_current desc, t.f_current desc, t.name, t.id)::integer as position
    from totals t
    where t.a_current > 0 or t.h_current > 0 or t.f_current > 0 or t.d_direct > 0 or t.d_indirect > 0
  ),
  prior_board as (
    select t.id, row_number() over (order by t.a_prior desc, t.h_prior desc, t.f_prior desc, t.name, t.id)::integer as position
    from totals t
    where t.a_prior > 0 or t.h_prior > 0 or t.f_prior > 0
  )
  select c.id, c.name, c.position, p.position, c.a_current, c.d_direct, c.d_indirect, c.h_current, c.h_direct, c.f_current
  from current_board c left join prior_board p on p.id = c.id
  order by c.position;
end;
$growth$;
revoke all on function public.leaderboard_agency_growth(timestamptz,timestamptz) from public, anon;
grant execute on function public.leaderboard_agency_growth(timestamptz,timestamptz) to authenticated;
