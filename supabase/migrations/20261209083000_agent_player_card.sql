-- Agent player card (Sam, 2026-12-08): the profile opens full screen with a FIFA-style card on top.
-- Every number is real: six stats rated 40..99 against the agency's active sellers (deal in the last 90 days),
-- plus the raw value behind each. Readable by an admin, the agent, or anyone above them (get_downline_agent_ids).
--
--   PRD production  annual premium posted in 90 days (percentile)
--   DLS deals       deals posted in 90 days (percentile)
--   PER persistency share of deals posted 30..365 days ago not cancelled or lapsed (min 3 deals, else null)
--   REC recruits    active direct recruits (percentile among sellers)
--   ACT activity    days with a posted deal in the last 30 days (percentile)
--   CTR contracting Ethos contract on MGN's sheet (agent_ethos_contract_status): submitted 99 .. missing 45
-- Overall = weighted mean of the stats that exist (PRD 30, DLS 20, PER 15, ACT 15, REC 10, CTR 10).
-- Idempotent.

create or replace function public.agent_player_card(p_agent uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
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
      case when me.deals90 > 0 then 40 + round(59 * me.pr_ap) else 40 end::int as prd,
      case when me.deals90 > 0 then 40 + round(59 * me.pr_deals) else 40 end::int as dls,
      case when me.aged >= 3 then greatest(40, least(99, round(me.aged_kept * 100.0 / me.aged)))::int end as per,
      case when me.deals90 > 0 then 40 + round(59 * me.pr_rec)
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
        (s.prd * 30 + s.dls * 20 + coalesce(s.per, 0) * 15 + s.act * 15 + s.rec * 10 + coalesce(s.ctr, 0) * 10)::numeric
        / (75 + case when s.per is null then 0 else 15 end + case when s.ctr is null then 0 else 10 end)),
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

revoke all on function public.agent_player_card(uuid) from public, anon;
grant execute on function public.agent_player_card(uuid) to authenticated;
