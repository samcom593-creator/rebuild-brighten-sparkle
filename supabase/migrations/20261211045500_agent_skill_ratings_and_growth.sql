CREATE OR REPLACE FUNCTION public.agent_player_card_v2(p_agent uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_me uuid;
  v jsonb;
begin
  if v_uid is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select id into v_me from public.agents where user_id = v_uid order by created_at desc limit 1;
  if not (public.has_role(v_uid, 'admin'::public.app_role)
          or exists (select 1 from public.agents a where a.id = p_agent and a.user_id = v_uid)
          or (v_me is not null and exists (select 1 from public.get_downline_agent_ids(v_me) d where d.agent_id = p_agent))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  with d as (
    select dl.agent_id, coalesce(dl.posted_at, dl.created_at) as at, dl.annual_premium, dl.status
    from public.deals dl
    where dl.duplicate_of_deal_id is null and coalesce(dl.posted_at, dl.created_at) >= now() - interval '365 days'
  ),
  m as (
    select a.id as agent_id,
      coalesce(sum(d.annual_premium) filter (where d.at >= now() - interval '90 days'), 0)::numeric as ap90,
      count(d.*) filter (where d.at >= now() - interval '90 days')::int as deals90,
      count(distinct (d.at at time zone 'America/Phoenix')::date) filter (where d.at >= now() - interval '30 days')::int as days30,
      count(d.*) filter (where d.at < now() - interval '30 days')::int as aged,
      count(d.*) filter (where d.at < now() - interval '30 days' and coalesce(d.status, '') not in ('cancelled', 'lapsed'))::int as aged_kept,
      (select count(*) from public.agents r where r.manager_id = a.id and not coalesce(r.is_deactivated, false) and r.id <> a.id)::int as recruits
    from public.agents a
    left join d on d.agent_id = a.id
    where not coalesce(a.is_deactivated, false)
    group by a.id
  ),
  peers as (
    select m.*,
      percent_rank() over (order by ap90) as pr_ap,
      percent_rank() over (order by deals90) as pr_deals,
      percent_rank() over (order by days30) as pr_days,
      percent_rank() over (order by recruits) as pr_rec,
      rank() over (order by ap90 desc) as ap_rank,
      count(*) over () as n
    from m where m.deals90 > 0
  ),
  me as (
    select m.*, p.pr_ap, p.pr_deals, p.pr_days, p.pr_rec, p.ap_rank, p.n,
      (select n from peers limit 1) as peer_count
    from m left join peers p on p.agent_id = m.agent_id
    where m.agent_id = p_agent
  ),
  stats as (
    select me.*,
      (select case when count(analysis.overall_score) >= 5 then round(avg(analysis.overall_score))::int end
       from public.readymode_dialer_calls c
       join public.readymode_call_analysis analysis on analysis.call_id = c.id and analysis.model = 'grade-v1'
       where c.agent_id = me.agent_id and c.call_started_at >= now() - interval '90 days'
         and analysis.stage_reached not in ('voicemail','no_contact')) as skill,
      case when me.deals90 > 0 then 40 + round(59 * me.pr_ap) else 40 end::int as prd,
      case when me.deals90 > 0 then 40 + round(59 * me.pr_deals) else 40 end::int as dls,
      case when me.aged >= 3 then greatest(40, least(99, round(me.aged_kept * 100.0 / me.aged)))::int end as per,
      case when exists (select 1 from public.agent_ethos_contract_status s where s.agent_id = me.agent_id and s.state = 'owner') then 99
           when me.deals90 > 0 then 40 + round(59 * me.pr_rec)
           when me.recruits > 0 then 60 else 40 end::int as rec,
      case when me.deals90 > 0 then 40 + round(59 * me.pr_days) else 40 end::int as act,
      (select case s.state when 'submitted' then 99 when 'owner' then 99 when 'in_ethos' then 90
                when 'needs_reparenting' then 72 when 'not_sent' then 55 else 45 end
       from public.agent_ethos_contract_status s where s.agent_id = me.agent_id) as ctr,
      (select s.state from public.agent_ethos_contract_status s where s.agent_id = me.agent_id) as ctr_state
    from me
  )
  select jsonb_build_object(
    'agentId', s.agent_id,
    'overall', round(
        (s.prd * 25 + s.dls * 10 + coalesce(s.per, 0) * 20 + s.act * 10 + s.rec * 15 + coalesce(s.skill, 0) * 20)::numeric
        / (60 + case when s.per is null then 0 else 20 end + case when s.skill is null then 0 else 20 end)),
    'position', case
        when s.ctr_state = 'owner' then 'OWN'
        when s.recruits >= 3 then 'MGR'
        when a.first_deal_at is null or a.first_deal_at >= now() - interval '30 days' then 'RKE'
        else 'PRO' end,
    'stats', jsonb_build_array(
      jsonb_build_object('key', 'PRD', 'label', 'Production', 'rating', s.prd, 'value', s.ap90, 'unit', 'usd90'),
      jsonb_build_object('key', 'DLS', 'label', 'Deals', 'rating', s.dls, 'value', s.deals90, 'unit', 'count90'),
      jsonb_build_object('key', 'PER', 'label', 'Persistency', 'rating', s.per,
        'value', case when s.aged >= 3 then round(s.aged_kept * 100.0 / s.aged) end, 'unit', 'pct'),
      jsonb_build_object('key', 'ACT', 'label', 'Activity', 'rating', s.act, 'value', s.days30, 'unit', 'days30'),
      jsonb_build_object('key', 'REC', 'label', 'Recruits', 'rating', s.rec, 'value', s.recruits, 'unit', 'count'),
      jsonb_build_object('key', 'SKL', 'label', 'Sales skill', 'rating', case when s.skill is not null then least(s.skill,99) end, 'value', s.skill, 'unit', 'score'),
      jsonb_build_object('key', 'CTR', 'label', 'Contracting', 'rating', s.ctr, 'value', s.ctr_state, 'unit', 'state')),
    'apRank', s.ap_rank,
    'peerCount', s.peer_count,
    'asOf', now()
  ) into v
  from stats s
  join public.agents a on a.id = s.agent_id;

  return v;
end;
$function$;
revoke all on function public.agent_player_card_v2(uuid) from public,anon;
grant execute on function public.agent_player_card_v2(uuid) to authenticated;

create or replace function public.owner_daily_hires()
returns table(day date, hires integer)
language sql stable security definer set search_path = ''
as $$
  with days as (
    select (now() at time zone 'America/Phoenix')::date - n as day
    from generate_series(0,29) n
  )
  select d.day, count(a.id)::integer from days d
  left join public.agents a on a.created_at >= (d.day::timestamp at time zone 'America/Phoenix')
    and a.created_at < ((d.day+1)::timestamp at time zone 'America/Phoenix')
    and a.canonical_agent_id is null
    and not public.is_placeholder_agent(a.agent_code, a.user_id)
  where (select public.is_sam())
  group by d.day order by d.day
$$;
revoke all on function public.owner_daily_hires() from public, anon;
grant execute on function public.owner_daily_hires() to authenticated;

create table galaxy_operations.agent_record_badges (
  agent_id uuid not null references public.agents(id),
  record_key text not null,
  honoree text not null,
  value_label text not null,
  period_label text not null,
  recognized_at timestamptz not null default now(),
  primary key (agent_id, record_key)
);
alter table galaxy_operations.agent_record_badges enable row level security;
revoke all on galaxy_operations.agent_record_badges from public, anon, authenticated;
create function public.agency_record_badges(p_agent uuid default null)
returns table(agent_id uuid, record_key text, honoree text, value_label text, period_label text)
language sql stable security definer set search_path='' as $$
  select b.agent_id,b.record_key,b.honoree,b.value_label,b.period_label
  from galaxy_operations.agent_record_badges b
  where (p_agent is null or b.agent_id=p_agent)
    and exists (select 1 from public.agents viewer where viewer.user_id=(select auth.uid()) and not coalesce(viewer.is_deactivated,false))
  order by b.record_key,b.honoree
$$;
revoke all on function public.agency_record_badges(uuid) from public,anon;
grant execute on function public.agency_record_badges(uuid) to authenticated;

do $$
declare sam uuid; jt uuid;
begin
  select id into strict sam from public.agents where agent_code='SJAMES01' and canonical_agent_id is null;
  select id into strict jt from public.agents where lower(trim(display_name))='jontay taylor' and canonical_agent_id is null and not coalesce(is_deactivated,false);
  insert into galaxy_operations.agent_record_badges(agent_id,record_key,honoree,value_label,period_label) values
    (jt,'01-production-10d','JT · Jontay Taylor','$50,000','in 10 days'),
    (sam,'02-production-day','Samuel James','$17,000','in one day'),
    (sam,'03-production-month','Samuel James','$60,000','in one month'),
    (sam,'04-hours-day','Samuel James','15 hours','in one day');
end $$;

-- Promote existing verified plaques to career badges once per agent and milestone.
create function galaxy_operations.record_career_badge() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into galaxy_operations.agent_record_badges(agent_id, record_key, honoree, value_label, period_label)
  select a.id, new.milestone_type, coalesce(a.display_name,'Agent'),
    case new.milestone_type when 'monthly_20k' then '$20,000' else '$100,000' end,
    case new.milestone_type when 'monthly_20k' then 'monthly ALP' else 'lifetime ALP' end
  from public.agents a where a.id = new.agent_id
  on conflict (agent_id,record_key) do nothing;
  return new;
end $$;
revoke all on function galaxy_operations.record_career_badge() from public, anon, authenticated;
create trigger career_badge_from_plaque after insert on public.plaque_awards
for each row when (new.milestone_type in ('monthly_20k','lifetime_100k'))
execute function galaxy_operations.record_career_badge();
insert into galaxy_operations.agent_record_badges(agent_id, record_key, honoree, value_label, period_label, recognized_at)
select a.id, p.milestone_type, coalesce(a.display_name,'Agent'),
  case p.milestone_type when 'monthly_20k' then '$20,000' else '$100,000' end,
  case p.milestone_type when 'monthly_20k' then 'monthly ALP' else 'lifetime ALP' end,
  coalesce(min(p.awarded_at),now())
from public.plaque_awards p join public.agents a on a.id=p.agent_id
where p.milestone_type in ('monthly_20k','lifetime_100k')
group by a.id, p.milestone_type
on conflict (agent_id,record_key) do nothing;
