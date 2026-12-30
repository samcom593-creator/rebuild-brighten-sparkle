-- Home, the admin overview and the agency block priced like the Finances board, and the owner told how
-- much later-month money has no carrier record behind it.
--
-- Before: Finances paid on the advance with Ethos comp rates (20261209090317), while Home ("My estimated
-- earnings", "Est. override"), the admin overview (finances_overview) and the agency block still priced a
-- full first year with an older rate lookup that used carrier averages. The same month read three ways.
--
-- After: all of them add up public.galaxy_money_ledger, the lines the Finances board adds up.
--   1. finances_overview_base       money from the ledger; later months are rows on the day they land.
--   2. scoped_production_scoreboard money fields replaced from the ledger after the board is built.
--   3. imo_by_agency_period_uncached + v_imo_by_agency  the owner's override at his up-front months. The
--      view also stops answering agents: it was readable by every signed-in user and carries the real
--      agency total and the owner's rate.
--   4. galaxy_money_board           owner only: later months already due on policies with no carrier
--      status, and how older policies that do have a status turned out. Never added to money earned.
--
-- No advance length is sent to anyone who was not already sent it (admins on galaxy_money_board).

-- 1. Admin overview (also the manager's agency earnings card and the caller's own tiles).
CREATE OR REPLACE FUNCTION public.finances_overview_base(p_scope text DEFAULT 'agency'::text, p_month date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_month_start date;
  v_scope text := lower(coalesce(p_scope, 'agency'));
  v_is_admin boolean := public.apex_is_admin();
  v_is_manager boolean := public.apex_has_any_role(array['manager']);
  v_personal_ids uuid[];
  v_scope_ids uuid[];
  v_earners uuid[];
  v_post text[];
  v_trail text[];
  v_vantage_head constant uuid := '431dff0d-7c82-4134-a85e-457e5226fc7f';
  v_gap_visible boolean := false;
  v_kpis jsonb;
  v_team_kpis jsonb;
  v_quad jsonb;
  v_forecast jsonb;
  v_payouts jsonb;
  v_breakdown jsonb;
  v_production jsonb;
begin
  if auth.uid() is null then raise exception 'authentication required'; end if;
  if v_scope not in ('mine', 'agency', 'imo') then v_scope := 'agency'; end if;
  if not v_is_admin and not v_is_manager then v_scope := 'mine'; end if;
  if v_scope = 'imo' and not v_is_admin then v_scope := 'agency'; end if;

  v_month_start := coalesce(date_trunc('month', p_month)::date, date_trunc('month', v_today)::date);

  with caller_canon as (
    select distinct coalesce(m.canonical_agent_id, a.id) as id
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
    where a.user_id = auth.uid()
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_personal_ids from caller_canon;

  if v_scope = 'mine' then
    v_scope_ids := v_personal_ids;
  elsif v_is_admin then
    select coalesce(array_agg(distinct coalesce(m.canonical_agent_id, a.id)), '{}'::uuid[])
    into v_scope_ids
    from public.agents a
    left join public.v_agent_canonical_map m on m.agent_id = a.id
    where not public.fn_agent_is_roster_excluded(a.id);
  else
    with recursive roots as (
      select a.id
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id = a.id
      where coalesce(m.canonical_agent_id, a.id) = any(v_personal_ids)
    ), hierarchy(id) as (
      select id from roots
      union
      select child.id
      from public.agents child
      join hierarchy parent
        on child.manager_id = parent.id
        or child.invited_by_manager_id = parent.id
        or child.switched_to_manager_id = parent.id
    )
    select coalesce(array_agg(distinct coalesce(m.canonical_agent_id, h.id)), '{}'::uuid[])
    into v_scope_ids
    from hierarchy h
    left join public.v_agent_canonical_map m on m.agent_id = h.id
    where not public.fn_agent_is_roster_excluded(h.id);
  end if;

  -- The Vantage daily gap is an agency aggregate: it belongs to the head and to
  -- whoever sits above the head, never to a leaf's "team". Same rule as the board.
  v_gap_visible := v_is_admin or (v_vantage_head = any(v_scope_ids));

  -- One ledger for every money figure on this page: the same lines the Finances board adds up. Rates follow
  -- the Ethos comp rule, a deal pays the earner's up-front months when it posts, and the months after
  -- that land one at a time on policies shown in force.
  drop table if exists _apex_finance_ledger;
  create temp table _apex_finance_ledger on commit drop as
  select l.* from public.galaxy_money_ledger(null) l;

  -- Whose lines the scope adds up. 'imo' is every seller's own money; 'mine' is the caller's own deals
  -- only; 'agency' is everything the caller is paid, overrides included.
  v_earners := case when v_scope = 'imo' then v_scope_ids else v_personal_ids end;
  v_post := case when v_scope = 'agency' then array['direct', 'override'] else array['direct'] end;
  v_trail := case when v_scope = 'agency' then array['direct_trail', 'override_trail'] else array['direct_trail'] end;

  drop table if exists _apex_finance_truth;
  create temp table _apex_finance_truth on commit drop as
  with mine as (
    select l.row_key, sum(l.amount) as amount, sum(l.amount * 12.0 / l.adv_months) as full_amount
    from _apex_finance_ledger l
    where l.earner = any(v_personal_ids) and l.kind in ('direct', 'override', 'gap')
    group by l.row_key
  ), own as (
    -- What each seller's own deal pays that seller when it posts.
    select l.row_key, sum(l.amount) as amount, sum(l.amount * 12.0 / l.adv_months) as full_amount
    from _apex_finance_ledger l
    where l.kind = 'direct'
    group by l.row_key
  )
  select
    t.row_key, t.origin, t.raw_agent_id, t.agent_id, t.agent_name, t.client_name, t.carrier, t.product,
    t.policy_number, t.annual_premium, t.posted_date, t.status, t.synced_at,
    coalesce(o.amount, 0) as direct_estimate,
    coalesce(t.agent_id = any(v_personal_ids), false) as is_mine,
    -- 'imo' is the agency-total lens: every seller's own money. Any other scope is the caller's money on
    -- the row: their own deal, the spread to their DIRECT report on a team deal, or the Vantage gap.
    case when v_scope = 'imo' then coalesce(o.amount, 0) else coalesce(m.amount, 0) end as viewer_estimate,
    case when v_scope = 'imo' then coalesce(o.full_amount, 0) else coalesce(m.full_amount, 0) end as full_estimate,
    case
      when v_scope = 'imo' then 'team_direct'
      when t.origin = 'external_daily_gap' then 'gap'
      when coalesce(t.agent_id = any(v_personal_ids), false) then 'direct'
      else 'override'
    end as component,
    false as later
  from public.v_production_comp_truth t
  left join mine m on m.row_key = t.row_key
  left join own o on o.row_key = t.row_key
  where
    -- In-scope real production (all scopes).
    t.agent_id = any(v_scope_ids)
    -- Plus the Vantage gap, ONLY on the agency view. The gap is an agency-level
    -- aggregate credited at the head; it must never leak into a personal ('mine')
    -- commission total, and 'imo' carries its own lens.
    or (
      v_scope = 'agency'
      and t.origin = 'external_daily_gap'
      and v_gap_visible
      and public.fn_agent_subagency(t.raw_agent_id) = 'vantage'
    )
  union all
  -- The later months, each on the day it lands. Not a new deal: no premium, never counted as a policy.
  select
    l.row_key, l.origin, t.raw_agent_id, l.seller, t.agent_name, t.client_name, l.carrier, t.product,
    t.policy_number, 0::numeric, l.d, t.status, t.synced_at,
    case when l.kind = 'direct_trail' then l.amount else 0 end,
    l.kind = 'direct_trail' and l.earner = any(v_personal_ids),
    l.amount,
    0::numeric,
    case when v_scope = 'imo' then 'team_direct' when l.kind = 'direct_trail' then 'direct' else 'override' end,
    true
  from _apex_finance_ledger l
  left join public.mv_production_comp_truth t on t.row_key = l.row_key
  where l.kind = any(v_trail) and l.earner = any(v_earners);

  select jsonb_build_object(
    'today', coalesce(round(sum(viewer_estimate) filter (where posted_date = v_today), 2), 0),
    'forecast_90d', coalesce(round(sum(viewer_estimate) filter (where posted_date >= v_today - 89), 2), 0),
    'mtd', coalesce(round(sum(viewer_estimate) filter (where posted_date >= date_trunc('month', v_today)::date), 2), 0),
    'ytd', coalesce(round(sum(viewer_estimate) filter (where posted_date >= date_trunc('year', v_today)::date), 2), 0)
  ) into v_kpis from _apex_finance_truth;

  -- Team gross: what every seller in scope is paid on their own deals, later months included.
  select jsonb_build_object(
    'today', coalesce(round(sum(l.amount) filter (where l.d = v_today), 2), 0),
    'mtd', coalesce(round(sum(l.amount) filter (where l.d >= date_trunc('month', v_today)::date), 2), 0),
    'ytd', coalesce(round(sum(l.amount) filter (where l.d >= date_trunc('year', v_today)::date), 2), 0)
  ) into v_team_kpis
  from _apex_finance_ledger l
  where l.kind in ('direct', 'direct_trail') and l.earner = any(v_scope_ids);

  select jsonb_build_object(
    'policies', (count(*) filter (where not later))::int,
    'alp', coalesce(sum(annual_premium), 0),
    'producers', (count(distinct agent_id) filter (where not later))::int,
    'last_synced_at', max(synced_at)
  ) into v_production from _apex_finance_truth;

  select jsonb_build_object(
    'direct_ytd', coalesce(round(sum(viewer_estimate) filter (
      where component in ('direct', 'team_direct')
        and posted_date >= date_trunc('year', v_today)::date), 2), 0),
    'override_pending', coalesce(round(sum(viewer_estimate) filter (
      where component in ('override', 'gap')
        and posted_date >= date_trunc('year', v_today)::date), 2), 0),
    -- Later months not yet due, on a policy shown in force or one too new for any later month to be due.
    -- An older policy with no status either way is left out, as it is from the money above.
    'trail_pending', coalesce((
      select round(sum(l.amount / l.adv_months * (
               select count(*) from generate_series(l.adv_months, 11) as k(n)
               where (l.d + make_interval(months => k.n))::date > v_today)), 2)
      from _apex_finance_ledger l
      where l.kind = any(v_post) and l.earner = any(v_earners)
        and not l.lost
        and (l.paid_out or (l.d + make_interval(months => l.adv_months))::date > v_today)
    ), 0),
    'renewal_pending', coalesce(round(sum(full_estimate * 0.05) filter (
      where posted_date <= v_today - 730), 2), 0)
  ) into v_quad from _apex_finance_truth;

  with run as (
    select
      coalesce(sum(viewer_estimate) filter (
        where component in ('direct', 'team_direct') and not later and posted_date >= v_today - 89), 0) / 3.0 as direct_m,
      coalesce(sum(viewer_estimate) filter (
        where component in ('override', 'gap') and not later and posted_date >= v_today - 89), 0) / 3.0 as override_m
    from _apex_finance_truth
  ), sched as (
    -- Later months by the month they land, on a policy shown in force or one too new for any later
    -- month to be due yet. An older policy with no status either way is left out, as it is above.
    select date_trunc('month', x.land)::date as lm, sum(x.slice) as amount
    from (
      select (l.d + make_interval(months => k.n))::date as land, l.amount / l.adv_months as slice
      from _apex_finance_ledger l
      cross join lateral generate_series(l.adv_months, 11) as k(n)
      where l.kind = any(v_post) and l.earner = any(v_earners)
        and not l.lost
        and (l.paid_out or (l.d + make_interval(months => l.adv_months))::date > v_today)
    ) x
    where x.land >= date_trunc('month', v_today)::date
    group by 1
  ), months as (
    select (date_trunc('month', v_today)::date + interval '1 month' * gs)::date as m
    from generate_series(0, 11) gs
  )
  select jsonb_agg(jsonb_build_object(
    'month', to_char(months.m, 'YYYY-MM'),
    'direct', round(run.direct_m),
    'override', round(run.override_m),
    'trail', round(coalesce((select s.amount from sched s where s.lm = months.m), 0)),
    'renewal', 0
  ) order by months.m)
  into v_forecast
  from months cross join run;

  with month_rows as (
    select * from _apex_finance_truth
    where posted_date >= v_month_start
      and posted_date < (v_month_start + interval '1 month')::date
    order by posted_date desc, viewer_estimate desc
    limit 500
  )
  select jsonb_build_object(
    'month', to_char(v_month_start, 'YYYY-MM'),
    'total', coalesce(round(sum(viewer_estimate), 2), 0),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
      'date', posted_date,
      'agent', agent_name,
      'client', client_name,
      'carrier', carrier,
      'product', product,
      'ap', annual_premium,
      'est', round(viewer_estimate, 2),
      'component', component,
      'later', later
    ) order by posted_date desc, viewer_estimate desc), '[]'::jsonb)
  ) into v_payouts from month_rows;

  select jsonb_build_object(
    'by_carrier', coalesce((select jsonb_agg(to_jsonb(x)) from (
      select coalesce(nullif(btrim(carrier), ''), 'Carrier N/A') as name,
        (count(*) filter (where not later))::int as deals, round(sum(annual_premium)) as ap, round(sum(viewer_estimate)) as est
      from _apex_finance_truth where posted_date > v_today - 365
      group by 1 order by sum(viewer_estimate) desc limit 20
    ) x), '[]'::jsonb),
    'by_product', coalesce((select jsonb_agg(to_jsonb(x)) from (
      select coalesce(nullif(btrim(product), ''), 'Product N/A') as name,
        (count(*) filter (where not later))::int as deals, round(sum(annual_premium)) as ap, round(sum(viewer_estimate)) as est
      from _apex_finance_truth where posted_date > v_today - 365
      group by 1 order by sum(viewer_estimate) desc limit 20
    ) x), '[]'::jsonb),
    'by_month', coalesce((select jsonb_agg(to_jsonb(x) order by x.name) from (
      select to_char(date_trunc('month', posted_date), 'YYYY-MM') as name,
        (count(*) filter (where not later))::int as deals, round(sum(annual_premium)) as ap, round(sum(viewer_estimate)) as est
      from _apex_finance_truth where posted_date > v_today - 365
      group by 1
    ) x), '[]'::jsonb),
    'by_agent_overrides', coalesce((select jsonb_agg(to_jsonb(x)) from (
      select agent_name as name, (count(*) filter (where not later))::int as deals,
        round(sum(annual_premium)) as ap, round(sum(viewer_estimate)) as est
      from _apex_finance_truth
      where component = 'override' and posted_date > v_today - 365
      group by 1 having sum(viewer_estimate) > 0
      order by sum(viewer_estimate) desc limit 30
    ) x), '[]'::jsonb)
  ) into v_breakdown;

  return jsonb_build_object(
    'scope', v_scope,
    'as_of', v_today,
    'comp_note', 'Posted production priced like the Finances board: Ethos comp rates, what each deal pays when it posts, then later months as they land on policies in force. Your own deals at your contract, plus the spread to your direct reports on their teams, plus the Vantage agency gap at the head.',
    'kpis', v_kpis,
    'team_kpis', v_team_kpis,
    'production', v_production,
    'commission_types', v_quad,
    'forecast', coalesce(v_forecast, '[]'::jsonb),
    'payouts', v_payouts,
    'breakdown', v_breakdown
  );
end;
$function$;

-- 2. Home scoreboard. The board itself is unchanged; its money fields are replaced from the ledger.
create or replace function public.scoped_production_scoreboard_uncached(p_start date, p_end date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v jsonb; downline jsonb; with_milestones jsonb;
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date := coalesce(p_start, v_today);
  v_end date := coalesce(p_end, v_today + 1);
  v_me uuid[];
  v_direct numeric; v_override numeric; v_gap numeric; v_team numeric;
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
    select l.earner, l.kind, l.seller, l.amount
      from public.galaxy_money_ledger(null) l
     where l.d >= v_start and l.d < v_end
  ), mine as materialized (
    select l.kind, l.seller, sum(l.amount) as amount
      from led l where l.earner = any(v_me)
     group by l.kind, l.seller
  ), own as materialized (
    select l.seller, sum(l.amount) as amount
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
               end, 0), 2))
             else '{}'::jsonb end as row_data
      from jsonb_array_elements(coalesce(with_milestones,'[]'::jsonb)) with ordinality r(row_data,position)
  )
  select (select coalesce(jsonb_agg(p.row_data order by p.position), '[]'::jsonb) from priced p),
         coalesce((select sum(m.amount) from mine m where m.kind in ('direct', 'direct_trail')), 0),
         coalesce((select sum(m.amount) from mine m where m.kind in ('override', 'override_trail')), 0),
         coalesce((select sum(m.amount) from mine m where m.kind = 'gap'), 0),
         coalesce((select sum(o.amount) from own o
                    where o.seller in (select p.seller from priced p where p.seller is not null)), 0)
    into with_milestones, v_direct, v_override, v_gap, v_team;

  -- The agency gap is shown as money only where it already was (the owner's view).
  v_gap_shown := jsonb_typeof(v #> '{earnings,external_gap_override,est}') = 'number';
  v_earnings := (v->'earnings') || jsonb_build_object(
    'direct', round(v_direct, 2),
    'override', round(v_override, 2),
    'estimated', round(v_direct + v_override + case when v_gap_shown then v_gap else 0 end, 2),
    'team_estimated', round(v_team, 2),
    'basis', case when v_gap_shown
      then 'What each deal pays when it posts, plus later months landing in these dates on policies in force: your own deals at your contract, your team''s at the spread to your direct report, and the Vantage agency gap at the head.'
      else 'What each deal pays you when it posts, plus later months landing in these dates on policies still in force: your own deals at your contract and your team''s at the spread to your direct report.' end);
  if v_gap_shown then
    v_earnings := jsonb_set(v_earnings, '{external_gap_override,est}', to_jsonb(round(v_gap, 2)));
  end if;

  return v || jsonb_build_object('downline_only',downline,'by_agent',with_milestones,'earnings',v_earnings);
end $function$;

-- 3. Agency block. The owner's override at his up-front months, and the view stops answering agents.
create or replace function public.imo_by_agency_period_uncached(p_start date, p_end date)
 returns table(agency text, is_primary boolean, policies integer, alp numeric, owner_override_pct numeric, est_owner_override_alp numeric)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with owner as (
    select pct as owner_pct from public.fn_agent_contract_pct('7c3c5581-3544-437f-bfe2-91391afb217d'::uuid)
  ), heads(agency, head_pct) as (
    select 'Vantage Financial'::text, pct from public.fn_agent_contract_pct('431dff0d-7c82-4134-a85e-457e5226fc7f'::uuid)
  ), agg as (
    select case when coalesce(public.fn_agent_subagency(u.agent_id) = 'vantage', false)
                then 'Vantage Financial' else 'APEX Financial' end as agency,
           not coalesce(public.fn_agent_subagency(u.agent_id) = 'vantage', false) as is_primary,
           count(*)::integer as policies,
           round(coalesce(sum(u.annual_premium), 0), 0) as alp
    from public.v_production_unified u
    left join public.v_agent_canonical_map m on m.agent_id = u.agent_id
    where u.posted_date >= p_start and u.posted_date < p_end
      and u.agent_id is not null
      and not public.fn_agent_is_roster_excluded(coalesce(m.canonical_agent_id, u.agent_id))
    group by 1, 2
  )
  select agg.agency, agg.is_primary, agg.policies, agg.alp,
         greatest(coalesce(o.owner_pct, 120) - coalesce(h.head_pct, coalesce(o.owner_pct, 120)), 0) as owner_override_pct,
         -- What the production pays the owner when it posts: the spread on his up-front months.
         round(agg.alp * greatest(coalesce(o.owner_pct, 120) - coalesce(h.head_pct, coalesce(o.owner_pct, 120)), 0) / 100.0
               * galaxy_operations.advance_months(true) / 12.0, 0) as est_owner_override_alp
  from agg
  left join heads h on h.agency = agg.agency
  cross join owner o
  order by agg.alp desc;
$function$;

create or replace view public.v_imo_by_agency as
 with bounds as (
         select (now() at time zone 'America/Phoenix'::text)::date as today,
            date_trunc('month'::text, (now() at time zone 'America/Phoenix'::text))::date as month_start
        ), scoped as (
         select u.annual_premium,
            u.posted_date,
            coalesce(fn_agent_subagency(u.agent_id) = 'vantage'::text, false) as is_vantage
           from v_production_unified u
             left join v_agent_canonical_map m on m.agent_id = u.agent_id
          where u.agent_id is not null and not fn_agent_is_roster_excluded(coalesce(m.canonical_agent_id, u.agent_id))
        ), owner as (
         select f.pct as owner_pct
           from fn_agent_contract_pct('7c3c5581-3544-437f-bfe2-91391afb217d'::uuid) f(pct, provenance)
        ), heads(agency, head_pct) as (
         select 'Vantage Financial'::text as text,
            f.pct
           from fn_agent_contract_pct('431dff0d-7c82-4134-a85e-457e5226fc7f'::uuid) f(pct, provenance)
        ), agg as (
         select
                case
                    when scoped.is_vantage then 'Vantage Financial'::text
                    else 'APEX Financial'::text
                end as agency,
            not scoped.is_vantage as is_primary,
            count(*)::integer as policies,
            round(sum(scoped.annual_premium), 0) as alp,
            round(coalesce(sum(scoped.annual_premium) filter (where scoped.posted_date >= bounds.month_start and scoped.posted_date <= bounds.today), 0::numeric), 0) as alp_mtd,
            count(*) filter (where scoped.posted_date >= bounds.month_start and scoped.posted_date <= bounds.today)::integer as policies_mtd,
            count(*) filter (where scoped.posted_date >= (bounds.today - 30) and scoped.posted_date <= bounds.today)::integer as policies_30d,
            round(coalesce(sum(scoped.annual_premium) filter (where scoped.posted_date >= (bounds.today - 30) and scoped.posted_date <= bounds.today), 0::numeric), 0) as alp_30d
           from scoped
             cross join bounds
          group by (
                case
                    when scoped.is_vantage then 'Vantage Financial'::text
                    else 'APEX Financial'::text
                end), (not scoped.is_vantage)
        )
 select agg.agency,
    agg.is_primary,
    agg.policies,
    agg.alp,
    agg.alp_mtd,
    agg.policies_mtd,
    agg.policies_30d,
    agg.alp_30d,
    coalesce(o.owner_pct, 120::numeric) as owner_pct,
    h.head_pct,
    greatest(coalesce(o.owner_pct, 120::numeric) - coalesce(h.head_pct, coalesce(o.owner_pct, 120::numeric)), 0::numeric) as owner_override_pct,
    round(agg.alp * greatest(coalesce(o.owner_pct, 120::numeric) - coalesce(h.head_pct, coalesce(o.owner_pct, 120::numeric)), 0::numeric) / 100.0 * galaxy_operations.advance_months(true)::numeric / 12.0, 0) as est_owner_override_alp,
    round(agg.alp_mtd * greatest(coalesce(o.owner_pct, 120::numeric) - coalesce(h.head_pct, coalesce(o.owner_pct, 120::numeric)), 0::numeric) / 100.0 * galaxy_operations.advance_months(true)::numeric / 12.0, 0) as est_owner_override_mtd,
    round(agg.alp_30d * greatest(coalesce(o.owner_pct, 120::numeric) - coalesce(h.head_pct, coalesce(o.owner_pct, 120::numeric)), 0::numeric) / 100.0 * galaxy_operations.advance_months(true)::numeric / 12.0, 0) as est_owner_override_30d
   from agg
     left join heads h on h.agency = agg.agency
     cross join owner o
  -- The real agency total and the owner's rate are the owner's. Only admin screens read this view; a
  -- signed-in agent asking for it directly gets no rows. Server jobs (not anon, not authenticated) still do.
  where current_user not in ('anon', 'authenticated') or public.api_is_admin_role()
  order by agg.alp desc;

-- 4. Later months with no carrier record behind them, for the owner's Finances.
create or replace function galaxy_operations.money_unbacked(p_earners uuid[])
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with t as (
    select (now() at time zone 'America/Phoenix')::date as today
  ), due as materialized (
    -- Later months already due on a line whose policy has no status either way: not shown in force
    -- (so not counted as earned) and not shown lost.
    select l.row_key, (l.d + make_interval(months => k.n))::date as land, l.amount / l.adv_months as slice
      from public.galaxy_money_ledger(p_earners) l
      cross join t
      cross join lateral generate_series(l.adv_months, 11) as k(n)
     where l.earner = any(p_earners)
       and l.kind in ('direct', 'override')
       and not l.paid_out and not l.lost
       and (l.d + make_interval(months => k.n))::date <= t.today
  ), seen as (
    -- How older policies that DO have a carrier status turned out (the retired AgentLink book is the only
    -- place a status was ever recorded for the carriers we have no feed for).
    select count(*) filter (where b.status in ('Active', 'Issued')) as in_force,
           count(*) filter (where b.status in ('Active', 'Issued', 'Lapsed', 'Lapse Pending', 'Cancelled',
                                               'Declined', 'Withdrawn', 'Not Taken')) as known
      from public.agentlink_book b cross join t
     where b.posted_date <= (t.today - interval '6 months')::date
  )
  select jsonb_build_object(
    'policies', (select count(distinct d.row_key) from due d where d.land >= date_trunc('year', t.today)::date),
    'month', coalesce((select round(sum(d.slice), 2) from due d where d.land >= date_trunc('month', t.today)::date), 0),
    'year', coalesce((select round(sum(d.slice), 2) from due d where d.land >= date_trunc('year', t.today)::date), 0),
    'seen_in_force', s.in_force,
    'seen_known', s.known)
    from t cross join seen s;
$function$;

revoke all on function galaxy_operations.money_unbacked(uuid[]) from public, anon, authenticated;
grant execute on function galaxy_operations.money_unbacked(uuid[]) to service_role;

CREATE OR REPLACE FUNCTION public.galaxy_money_board(p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  own_ids uuid[];
  ids uuid[];
  lane record;
  v_rows jsonb;
  v_people jsonb;
  v_recent jsonb;
  v_first date;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;

  select coalesce(array_agg(distinct coalesce(t.canonical_id, a.id)), '{}'::uuid[]) into own_ids
    from public.agents a left join public.mv_agent_truth t on t.agent_id = a.id
   where a.user_id = uid;

  if p_agent_id is null then
    ids := own_ids;
  else
    select array[coalesce((select t.canonical_id from public.mv_agent_truth t where t.agent_id = p_agent_id), p_agent_id)]
      into ids;
    if not (ids <@ own_ids) and not public.apex_can_read_agent(p_agent_id) then
      raise exception 'not allowed to read this agent' using errcode = '42501';
    end if;
  end if;
  if coalesce(array_length(ids, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_agent_record');
  end if;

  select max(l.name) as name, bool_or(l.licensed) as licensed, bool_or(l.ethos) as ethos,
         max(l.pct) as pct, max(l.provenance) filter (where l.pct is not null) as provenance,
         max(l.sheet_level) as sheet_level
    into lane
    from public.galaxy_money_lanes(ids) l;

  with e as materialized (
    select * from public.galaxy_money_ledger(ids)
  ), referral as (
    -- Referral lane: $100 per deal, earned once the policy shows in force or paid; nothing on a lost policy.
    select x.d,
           case when x.paid_out then 'referral' else 'referral_pending' end as kind,
           x.seller, null::uuid as via, count(*)::int as n, sum(x.ap) as ap, 100::numeric as rate,
           count(*) * 100::numeric as amount
      from e x
     where x.kind = 'direct' and not x.lost
     group by 1, 2, 3
    union all
    -- What the same deals would have paid licensed with an Ethos contract: 70% comp, 6-month advance.
    select x.d, 'would_pay', x.seller, null::uuid, count(*)::int, sum(x.ap), 70::numeric, sum(x.ap) * 0.70 * 0.5
      from e x
     where x.kind = 'direct' and not x.lost
     group by 1, 3
  ), earned as (
    select x.d, x.kind, x.seller, x.via, count(*)::int as n, sum(x.ap) as ap, x.rate, sum(x.amount) as amount
      from e x
     group by x.d, x.kind, x.seller, x.via, x.rate
    union all
    select least(x.lost_on, v_today), 'cb_' || x.kind, x.seller, x.via, count(*)::int, sum(x.ap), x.rate, sum(x.clawback)
      from e x
     where x.lost and x.kind in ('direct', 'override')
     group by least(x.lost_on, v_today), x.kind, x.seller, x.via, x.rate
  ), picked as materialized (
    select * from referral where not (coalesce(lane.licensed, false) and coalesce(lane.ethos, false))
    union all
    select * from earned where coalesce(lane.licensed, false) and coalesce(lane.ethos, false)
  ), recent as (
    -- The latest lines, newest first, so the page can show what each deal paid. Client names only on own deals.
    select to_char(x.d, 'YYYY-MM-DD') as d, x.kind, x.seller, x.via, x.client_name as client, x.carrier,
           round(x.ap, 2) as ap, x.rate, round(x.amount, 2) as amount,
           case when x.lost then 'lost' when x.paid_out then 'paid' else 'pending' end as state
      from e x
     where x.kind in ('direct', 'override')
     order by x.d desc, x.amount desc
     limit 60
  ), needed as (
    select p.seller as id from picked p where p.seller is not null
    union select p.via from picked p where p.via is not null
    union select r.seller from recent r where r.seller is not null
    union select r.via from recent r where r.via is not null
  ), names as (
    select coalesce(t.canonical_id, a.id) as canon, max(coalesce(pr.full_name, a.display_name)) as name
      from public.agents a
      left join public.mv_agent_truth t on t.agent_id = a.id
      left join public.profiles pr on pr.id = a.user_id
     where coalesce(t.canonical_id, a.id) in (select n.id from needed n)
     group by 1
  )
  select (select coalesce(jsonb_agg(jsonb_build_array(to_char(p.d, 'YYYY-MM-DD'), p.kind, p.seller, p.via, p.n,
                                                     round(p.ap, 2), p.rate, round(p.amount, 2))
                                    order by p.d, p.kind), '[]'::jsonb) from picked p),
         (select min(p.d) from picked p),
         (select coalesce(jsonb_object_agg(n.canon::text, n.name), '{}'::jsonb) from names n),
         (select coalesce(jsonb_agg(to_jsonb(r) order by r.d desc, r.amount desc), '[]'::jsonb) from recent r)
    into v_rows, v_first, v_people, v_recent;

  return jsonb_build_object(
    'ok', true,
    'as_of', to_char(v_today, 'YYYY-MM-DD'),
    'first_day', to_char(v_first, 'YYYY-MM-DD'),
    'viewing_other', p_agent_id is not null and not (ids <@ own_ids),
    'agent', jsonb_build_object(
      'id', ids[1], 'name', lane.name,
      'pct', lane.pct, 'pct_used', coalesce(lane.pct, 60), 'provenance', coalesce(lane.provenance, 'unknown'),
      'ethos_level', public.fn_ethos_level_for_pct(coalesce(lane.pct, 60)),
      'sheet_level', lane.sheet_level,
      'licensed', coalesce(lane.licensed, false), 'ethos_contract', coalesce(lane.ethos, false),
      'referral_lane', not (coalesce(lane.licensed, false) and coalesce(lane.ethos, false)),
      'downline', (select count(*)::int from public.mv_hierarchy_hops h where h.root = any(ids) and h.member <> h.root))
      -- The advance length goes to the owner's screens only. Agents are never sent it.
      || case when public.apex_is_admin()
              then jsonb_build_object('advance_months', galaxy_operations.advance_months(ids[1])) else '{}'::jsonb end,
    -- Owner's screens only: later months already due on policies with no carrier status either way.
    'unbacked', case when public.apex_is_admin() then galaxy_operations.money_unbacked(ids) else null end,
    'rows', v_rows,
    'people', v_people,
    'recent', v_recent
  );
end;
$function$;
