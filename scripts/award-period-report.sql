-- Both limits are inclusive Phoenix posting dates. Keep the individual eligibility
-- rules aligned with galaxy_operations.production_recognition_report.
with posted as materialized (
  select agent_id, annual_premium, origin from public.v_production_canonical
  where posted_date between $START::date and $DAY::date and annual_premium > 0
), totals as materialized (
  select coalesce(m.canonical_agent_id, p.agent_id) as id,
         round(sum(p.annual_premium),2) as ap, count(*)::integer as deals
  from posted p
  left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
  where p.origin is distinct from 'external_daily_gap'
  group by 1
), ranked as (
  select a.id, a.display_name as name, t.ap,t.deals, pic.photo_url
  from totals t join public.agents a on a.id=t.id
  left join lateral (
    select coalesce(nullif(btrim(p.avatar_url),''),nullif(btrim(p.photo_url),'')) as photo_url
    from public.profiles p where (p.id=a.profile_id or p.user_id=a.user_id)
      and coalesce(nullif(btrim(p.avatar_url),''),nullif(btrim(p.photo_url),'')) is not null
    order by (p.id=a.profile_id) desc nulls last,p.id limit 1
  ) pic on true
  where nullif(btrim(a.display_name),'') is not null
    and not public.is_placeholder_agent(a.agent_code,a.user_id)
    and not public.fn_agent_is_roster_excluded(a.id)
), hires as (
  select count(*)::int as total, count(*) filter (where a.license_status::text='licensed')::int as licensed
  from galaxy_operations.verified_agent_hire_dates h
  join public.agents a on a.id=h.agent_id
  where $WEEKLY and h.hire_day between $START::date and $DAY::date
    and coalesce(a.account_mode,'agent')='agent'
    and not public.is_placeholder_agent(a.agent_code,a.user_id)
    and not public.fn_agent_is_roster_excluded(a.id)
), summary as (
  select coalesce(jsonb_agg(to_jsonb(r) order by r.ap desc,r.deals desc,r.id),'[]'::jsonb) as people from ranked r
)
select jsonb_build_object('day',$DAY::date,'ranked',people,'producers',people,'total_ap',(select posted_ap from galaxy_operations.team_policy_totals($START::date,$DAY::date+1)),
  'agent_count',jsonb_array_length(people),'hires',(select to_jsonb(hires) from hires)) from summary;
