-- Full-year money headline (Sam, 2026-12-09): "give it an option to show what the full amount is, and then in
-- smaller text put the advance ... publicly should show the full year, because that's what they're gonna make."
-- Presentation only: the ledger is unchanged. Each money RPC that feeds a headline now also sends the full first
-- year of the same deals (premium x rate = advance x 12 / advance months; later-month lines are already inside
-- it). Screens show that as the headline and the advance they already sent as the small line under it.
-- The advance length itself is still never sent to an agent.

-- 1. Owner top-earners board and the Awards poster: full first year beside the advance.
CREATE OR REPLACE FUNCTION public.galaxy_owner_money_leaders(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date;
  v_end date;
  v_prev_start date;
  v_prev_end date;
  v_result jsonb;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  v_end := least(coalesce(p_end, v_today), v_today);
  v_start := least(coalesce(p_start, date_trunc('month', v_today)::date), v_end);
  v_prev_end := v_start - 1;
  v_prev_start := v_prev_end - (v_end - v_start);

  with lanes as materialized (
    select * from public.galaxy_money_lanes(null)
  ), e as materialized (
    select * from public.galaxy_money_ledger(null)
  ), owners as (
    select distinct coalesce(t.canonical_id, a.id) as canon
      from public.user_roles ur
      join public.agents a on a.user_id = ur.user_id
      left join public.mv_agent_truth t on t.agent_id = a.id
     where ur.role::text in ('admin', 'super_admin', 'owner')
  ), per as (
    select e.earner,
           coalesce(sum(e.amount) filter (where e.kind in ('direct', 'direct_trail') and e.d between v_start and v_end), 0) as direct,
           coalesce(sum(e.amount) filter (where e.kind in ('override', 'gap', 'override_trail') and e.d between v_start and v_end), 0) as override,
           coalesce(sum(e.clawback) filter (where e.lost and e.kind in ('direct', 'override')
                                            and least(e.lost_on, v_today) between v_start and v_end), 0) as chargebacks,
           coalesce(sum(e.amount) filter (where e.d between v_prev_start and v_prev_end), 0) as prev_gross,
           coalesce(sum(e.amount), 0) as lifetime,
           -- Full first year on the deals posted in the dates: premium x rate (advance x 12 / advance months).
           -- Later-month lines are part of that year already, so they are left out here.
           coalesce(sum(e.amount * 12.0 / e.adv_months) filter (where e.kind = 'direct' and e.d between v_start and v_end), 0) as full_direct,
           coalesce(sum(e.amount * 12.0 / e.adv_months) filter (where e.kind in ('override', 'gap') and e.d between v_start and v_end), 0) as full_override,
           coalesce(sum(e.clawback * 12.0 / e.adv_months) filter (where e.lost and e.kind in ('direct', 'override')
                                            and least(e.lost_on, v_today) between v_start and v_end), 0) as full_chargebacks,
           coalesce(sum(e.amount * 12.0 / e.adv_months) filter (where e.kind in ('direct', 'override', 'gap') and e.d between v_prev_start and v_prev_end), 0) as full_prev_gross,
           count(*) filter (where e.kind = 'direct' and e.d between v_start and v_end)::int as deals,
           coalesce(sum(e.ap) filter (where e.kind = 'direct' and e.d between v_start and v_end), 0) as own_ap,
           coalesce(sum(e.ap) filter (where e.kind = 'override' and e.d between v_start and v_end), 0) as team_ap,
           count(*) filter (where e.kind = 'direct' and not e.lost and e.paid_out and e.d between v_start and v_end)::int as paid_deals,
           count(*) filter (where e.kind = 'direct' and not e.lost and not e.paid_out and e.d between v_start and v_end)::int as pending_deals,
           count(*) filter (where e.kind = 'direct' and not e.lost and e.paid_out and e.d between v_prev_start and v_prev_end)::int as prev_paid_deals,
           count(*) filter (where e.kind = 'direct' and not e.lost and e.paid_out)::int as lifetime_paid_deals,
           max(e.d) filter (where e.kind = 'direct') as last_deal_on
      from e
     group by e.earner
  ), board as (
    select l.canon, l.name, l.licensed, l.referral_lane, l.pct, l.sheet_level, l.sheet_pct, l.active, l.roster_excluded,
           l.joined_on, m.name as manager_name,
           (l.canon in (select canon from owners)) as is_owner,
           case when l.referral_lane then 0 else coalesce(p.direct, 0) end as direct,
           case when l.referral_lane then 0 else coalesce(p.override, 0) end as override,
           case when l.referral_lane then coalesce(p.paid_deals, 0) * 100 else 0 end as referral,
           case when l.referral_lane then coalesce(p.pending_deals, 0) * 100 else 0 end as referral_pending,
           case when l.referral_lane then 0 else coalesce(p.chargebacks, 0) end as chargebacks,
           case when l.referral_lane then coalesce(p.prev_paid_deals, 0) * 100 else coalesce(p.prev_gross, 0) end as prev_gross,
           case when l.referral_lane then coalesce(p.lifetime_paid_deals, 0) * 100 else coalesce(p.lifetime, 0) end as lifetime,
           case when l.referral_lane then 0 else coalesce(p.full_direct, 0) end as full_direct,
           case when l.referral_lane then 0 else coalesce(p.full_override, 0) end as full_override,
           case when l.referral_lane then 0 else coalesce(p.full_chargebacks, 0) end as full_chargebacks,
           case when l.referral_lane then coalesce(p.prev_paid_deals, 0) * 100 else coalesce(p.full_prev_gross, 0) end as full_prev_gross,
           coalesce(p.deals, 0) as deals, coalesce(p.own_ap, 0) as own_ap, coalesce(p.team_ap, 0) as team_ap,
           p.last_deal_on
      from lanes l
      left join per p on p.earner = l.canon
      left join lanes m on m.canon = l.manager
  ), scored as (
    select b.*, (b.direct + b.override + b.referral) as gross,
           (b.direct + b.override + b.referral - b.chargebacks) as net,
           (b.full_direct + b.full_override + b.referral) as full_gross,
           (b.full_direct + b.full_override + b.referral - b.full_chargebacks) as full_net
      from board b
  )
  select jsonb_build_object(
    'ok', true,
    'as_of', to_char(v_today, 'YYYY-MM-DD'),
    'start', to_char(v_start, 'YYYY-MM-DD'), 'end', to_char(v_end, 'YYYY-MM-DD'),
    'prev_start', to_char(v_prev_start, 'YYYY-MM-DD'), 'prev_end', to_char(v_prev_end, 'YYYY-MM-DD'),
    'totals', (select jsonb_build_object(
        'earners', count(*) filter (where s.gross > 0 and not s.is_owner),
        'paid_to_team', coalesce(round(sum(s.gross) filter (where not s.is_owner), 2), 0),
        'owner_gross', coalesce(round(sum(s.gross) filter (where s.is_owner), 2), 0),
        'owner_net', coalesce(round(sum(s.net) filter (where s.is_owner), 2), 0),
        'chargebacks', coalesce(round(sum(s.chargebacks) filter (where not s.is_owner), 2), 0),
        'paid_to_team_full', coalesce(round(sum(s.full_gross) filter (where not s.is_owner), 2), 0),
        'owner_gross_full', coalesce(round(sum(s.full_gross) filter (where s.is_owner), 2), 0),
        'owner_net_full', coalesce(round(sum(s.full_net) filter (where s.is_owner), 2), 0),
        'chargebacks_full', coalesce(round(sum(s.full_chargebacks) filter (where not s.is_owner), 2), 0),
        'not_earning', count(*) filter (where s.gross = 0 and s.active and s.licensed and not s.is_owner),
        'licensed_active', count(*) filter (where s.active and s.licensed and not s.is_owner))
      from scored s),
    'earners', coalesce((select jsonb_agg(to_jsonb(x) order by x.full_net desc, x.full_gross desc) from (
        select s.canon as id, s.name, s.is_owner, s.licensed, s.referral_lane, s.pct, s.sheet_level,
               public.fn_ethos_level_for_pct(coalesce(s.pct, 60)) as ethos_level, s.manager_name,
               round(s.direct, 2) as direct, round(s.override, 2) as override, s.referral, s.referral_pending,
               round(s.chargebacks, 2) as chargebacks, round(s.gross, 2) as gross, round(s.net, 2) as net,
               round(s.prev_gross, 2) as prev_gross, round(s.lifetime, 2) as lifetime,
               round(s.full_direct, 2) as full_direct, round(s.full_override, 2) as full_override,
               round(s.full_chargebacks, 2) as full_chargebacks, round(s.full_gross, 2) as full_gross,
               round(s.full_net, 2) as full_net, round(s.full_prev_gross, 2) as full_prev_gross,
               s.deals, round(s.own_ap, 2) as own_ap, round(s.team_ap, 2) as team_ap,
               to_char(s.last_deal_on, 'YYYY-MM-DD') as last_deal_on
          from scored s
         where s.gross > 0 or s.referral_pending > 0
      ) x), '[]'::jsonb),
    'not_earning', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_deal_on desc nulls last, x.name) from (
        select s.canon as id, s.name, s.pct, s.manager_name,
               round(s.prev_gross, 2) as prev_gross, round(s.lifetime, 2) as lifetime,
               to_char(s.last_deal_on, 'YYYY-MM-DD') as last_deal_on,
               case when s.last_deal_on is not null then v_today - s.last_deal_on end as days_since_deal,
               to_char(s.joined_on, 'YYYY-MM-DD') as joined_on
          from scored s
         where s.gross = 0 and s.referral_pending = 0 and s.active and s.licensed and not s.is_owner
      ) x), '[]'::jsonb),
    'comp_mismatch', coalesce((select jsonb_agg(to_jsonb(x) order by x.lifetime desc) from (
        select s.canon as id, s.name, s.pct,
               public.fn_ethos_level_for_pct(s.sheet_pct) as sheet_level,
               s.sheet_pct,
               round(s.lifetime, 2) as lifetime
          from scored s
         where s.sheet_pct is not null and s.pct is not null and not s.is_owner and s.active
           and s.pct <> s.sheet_pct
           and s.last_deal_on >= v_today - 120
      ) x), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$function$;

-- 2. Home earnings: full first year beside the advance, per row and in total.
CREATE OR REPLACE FUNCTION public.scoped_production_scoreboard_uncached(p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb; downline jsonb; with_milestones jsonb;
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date := coalesce(p_start, v_today);
  v_end date := coalesce(p_end, v_today + 1);
  v_me uuid[];
  v_direct numeric; v_override numeric; v_gap numeric; v_team numeric;
  v_direct_full numeric; v_override_full numeric; v_gap_full numeric; v_team_full numeric;
  v_gap_shown boolean;
  v_earnings jsonb;
begin
  v := public.scoped_production_scoreboard_before_outcomes(p_start,p_end);
  select jsonb_build_object('ap',coalesce(sum((r->>'ap')::numeric),0),
    'policies',(v->>'downline_policy_count')::integer, 'agents',count(*)) into downline
    from jsonb_array_elements(coalesce(v->'by_agent','[]'::jsonb)) r
   where coalesce((r->>'is_self')::boolean,false)=false
     and coalesce((r->>'external')::boolean,false)=false
     and nullif(r->>'first_hop_id','') is not null;

  select coalesce(jsonb_agg(r.row_data || jsonb_build_object('first_policy_date', milestone.first_on)
    order by r.position), '[]'::jsonb)
    into with_milestones
    from jsonb_array_elements(coalesce(v->'by_agent','[]'::jsonb)) with ordinality r(row_data,position)
    left join lateral (
      select min(p.posted_date) as first_on from public.mv_production_comp_truth p
      where p.agent_id=case when not coalesce((r.row_data->>'external')::boolean,false)
        then nullif(r.row_data->>'agent_id','')::uuid end
        and p.origin is distinct from 'external_daily_gap' and p.annual_premium>0
    ) milestone on true;

  if jsonb_typeof(v->'earnings') is distinct from 'object' then
    return v || jsonb_build_object('downline_only',downline,'by_agent',with_milestones);
  end if;

  select coalesce(array_agg(distinct coalesce(m.canonical_agent_id, a.id)), '{}'::uuid[]) into v_me
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
   where a.user_id = auth.uid();

  -- The viewer's money in these dates, from the ledger the Finances board adds up: Ethos comp rates, what
  -- each deal pays when it posts, and later months landing in the window on policies shown in force.
  with led as materialized (
    select l.earner, l.kind, l.seller, l.amount,
           -- Full first year: posting lines x 12 / advance months. Later-month lines are already inside it.
           case when l.kind in ('direct', 'override', 'gap') then l.amount * 12.0 / l.adv_months else 0 end as full_amount
      from public.galaxy_money_ledger(null) l
     where l.d >= v_start and l.d < v_end
  ), mine as materialized (
    select l.kind, l.seller, sum(l.amount) as amount, sum(l.full_amount) as full_amount
      from led l where l.earner = any(v_me)
     group by l.kind, l.seller
  ), own as materialized (
    select l.seller, sum(l.amount) as amount, sum(l.full_amount) as full_amount
      from led l where l.kind = 'direct'
     group by l.seller
  ), priced as (
    select r.position,
           case when not coalesce((r.row_data->>'external')::boolean, false)
                then nullif(r.row_data->>'agent_id','')::uuid end as seller,
           r.row_data || case
             -- A null figure (a manager's view of the unattributed agency line) stays null.
             when jsonb_typeof(r.row_data->'est_override') = 'number' then jsonb_build_object('est_override', round(coalesce(
               case
                 when coalesce((r.row_data->>'external')::boolean, false)
                   then (select sum(m.amount) from mine m where m.kind = 'gap')
                 when coalesce((r.row_data->>'is_self')::boolean, false)
                   then (select sum(m.amount) from mine m
                          where m.kind = 'direct' and m.seller = nullif(r.row_data->>'agent_id','')::uuid)
                 else (select sum(m.amount) from mine m
                        where m.kind = 'override' and m.seller = nullif(r.row_data->>'agent_id','')::uuid)
               end, 0), 2),
               'est_override_full', round(coalesce(
               case
                 when coalesce((r.row_data->>'external')::boolean, false)
                   then (select sum(m.full_amount) from mine m where m.kind = 'gap')
                 when coalesce((r.row_data->>'is_self')::boolean, false)
                   then (select sum(m.full_amount) from mine m
                          where m.kind = 'direct' and m.seller = nullif(r.row_data->>'agent_id','')::uuid)
                 else (select sum(m.full_amount) from mine m
                        where m.kind = 'override' and m.seller = nullif(r.row_data->>'agent_id','')::uuid)
               end, 0), 2))
             else '{}'::jsonb end as row_data
      from jsonb_array_elements(coalesce(with_milestones,'[]'::jsonb)) with ordinality r(row_data,position)
  )
  select (select coalesce(jsonb_agg(p.row_data order by p.position), '[]'::jsonb) from priced p),
         coalesce((select sum(m.amount) from mine m where m.kind in ('direct', 'direct_trail')), 0),
         coalesce((select sum(m.amount) from mine m where m.kind in ('override', 'override_trail')), 0),
         coalesce((select sum(m.amount) from mine m where m.kind = 'gap'), 0),
         coalesce((select sum(o.amount) from own o
                    where o.seller in (select p.seller from priced p where p.seller is not null)), 0),
         coalesce((select sum(m.full_amount) from mine m where m.kind = 'direct'), 0),
         coalesce((select sum(m.full_amount) from mine m where m.kind = 'override'), 0),
         coalesce((select sum(m.full_amount) from mine m where m.kind = 'gap'), 0),
         coalesce((select sum(o.full_amount) from own o
                    where o.seller in (select p.seller from priced p where p.seller is not null)), 0)
    into with_milestones, v_direct, v_override, v_gap, v_team, v_direct_full, v_override_full, v_gap_full, v_team_full;

  -- The agency gap is shown as money only where it already was (the owner's view).
  v_gap_shown := jsonb_typeof(v #> '{earnings,external_gap_override,est}') = 'number';
  v_earnings := (v->'earnings') || jsonb_build_object(
    'direct', round(v_direct, 2),
    'override', round(v_override, 2),
    'estimated', round(v_direct + v_override + case when v_gap_shown then v_gap else 0 end, 2),
    'team_estimated', round(v_team, 2),
    'direct_full', round(v_direct_full, 2),
    'override_full', round(v_override_full, 2),
    'estimated_full', round(v_direct_full + v_override_full + case when v_gap_shown then v_gap_full else 0 end, 2),
    'team_estimated_full', round(v_team_full, 2),
    'basis', case when v_gap_shown
      then 'What each deal pays when it posts, plus later months landing in these dates on policies in force: your own deals at your contract, your team''s at the spread to your direct report, and the Vantage agency gap at the head.'
      else 'What each deal pays you when it posts, plus later months landing in these dates on policies still in force: your own deals at your contract and your team''s at the spread to your direct report.' end);
  if v_gap_shown then
    v_earnings := jsonb_set(v_earnings, '{external_gap_override,est}', to_jsonb(round(v_gap, 2)));
    v_earnings := jsonb_set(v_earnings, '{external_gap_override,est_full}', to_jsonb(round(v_gap_full, 2)));
  end if;

  return v || jsonb_build_object('downline_only',downline,'by_agent',with_milestones,'earnings',v_earnings);
end $function$;
