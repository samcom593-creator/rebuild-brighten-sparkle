-- Finances: advance terms and Ethos comp rates (Sam, 2026-12-09).
--   "Accounting for the 9-month advance for me ... these agents, they're all on 6 months advance. Don't tell
--    them ... Just make sure you're calculating for that in their finances ... calculate the numbers through
--    ethos comps ... use the ethos comps and spreads. I want to properly calculate how much I'm making."
--
-- Until now every Finances figure was the full first-year amount (premium x rate), as if it were all paid the
-- day the deal posted. From here:
--   advance months   9 for the principal (Sam), 6 for everyone else. One place: galaxy_operations.advance_months.
--   paid at posting  premium x rate x advance months / 12 (own deals at the earner's rate, overrides at the
--                    spread to the DIRECT report, each on the EARNER's own advance).
--   paid later       one twelfth a month for the months after the advance, only on a policy a carrier record
--                    or the deal shows in force. No status either way pays nothing.
--   chargeback       a lost policy takes back the advance that was paid on it.
--   rate             the Ethos comp level. A rate someone set on the site stands (those are comp decisions).
--                    Otherwise the level on the Ethos workbook; otherwise the 60 starting level. Carrier
--                    averages and AgentLink carrier maximums are no longer used on Finances.
-- The advance length is sent only to an admin's own screens. Agents are never sent it or shown it.
-- Not changed: referral lane ($100 a deal), would_pay, the Home scoreboard and finances_overview.

-- The one place the advance lengths live.
create or replace function galaxy_operations.advance_months(p_is_principal boolean)
returns integer
language sql
immutable
set search_path to ''
as $function$
  select case when p_is_principal is true then 9 else 6 end;
$function$;
-- For one agent. Finding the principal costs about 50 ms, so set-based callers look it up once and use the
-- boolean form per row.
create or replace function galaxy_operations.advance_months(p_agent uuid)
returns integer
language sql
stable
set search_path to ''
as $function$
  select galaxy_operations.advance_months(p_agent is not null and p_agent = galaxy_operations.ethos_direct_principal_agent());
$function$;
revoke all on function galaxy_operations.advance_months(boolean) from public, anon, authenticated;
revoke all on function galaxy_operations.advance_months(uuid) from public, anon, authenticated;
grant execute on function galaxy_operations.advance_months(boolean) to service_role;
grant execute on function galaxy_operations.advance_months(uuid) to service_role;

-- 1. Rates. Adds sheet_pct (the Ethos workbook's level as a percent) and applies the Ethos comp rule to pct.
drop function if exists public.galaxy_money_lanes(uuid[]);
create function public.galaxy_money_lanes(p_canons uuid[] default null)
returns table(
  canon uuid, name text, licensed boolean, ethos boolean, referral_lane boolean,
  pct numeric, provenance text, sheet_level text, roster_excluded boolean, active boolean,
  manager uuid, joined_on date, sheet_pct numeric
)
language sql
stable security definer
set search_path to ''
as $function$
  with sheet as (
    select s.id from public.ethos_sheet_snapshots s where s.status = 'complete' order by s.fetched_at desc limit 1
  ), sheet_levels as materialized (
    select nullif(regexp_replace(coalesce(sr.npn, ''), '[^0-9]', '', 'g'), '') as npn,
           max(sr.comp_level) filter (where sr.comp_level ~ '^Level [0-9]+$') as comp_level
      from public.ethos_sheet_rows sr
      join sheet on sr.snapshot_id = sheet.id
     group by 1
  ), book_npn as materialized (
    select distinct nullif(regexp_replace(coalesce(b.agent_npn, ''), '[^0-9]', '', 'g'), '') as npn
      from public.carrier_book_policies b
     where b.carrier ilike '%ethos%'
  ), ev_agent as materialized (
    select m.agent_id from public.contract_review_marks m where m.carrier_key ilike '%ethos%'
    union
    select b.agent_id from public.carrier_book_policies b where b.carrier ilike '%ethos%' and b.agent_id is not null
    union
    select e.agent_id from public.ethos_callsheet_people e
     where e.agent_id is not null and (e.on_ethos or e.comp_level is not null)
    union
    select c.agent_id from public.contracting_ethos_approvals c where c.approved_at is not null and c.agent_id is not null
  ), callsheet_level as materialized (
    select distinct on (e.agent_id) e.agent_id, e.comp_level
      from public.ethos_callsheet_people e
     where e.agent_id is not null and e.comp_level ~ '^Level [0-9]+$'
     order by e.agent_id, e.snapshot_on desc nulls last
  ), fresh_sheet as materialized (
    -- MGN's Ethos workbook as the contract check reads it every 30 minutes (New Agents + Needs Reparenting).
    select nullif(regexp_replace(coalesce(ps.npn, ''), '[^0-9]', '', 'g'), '') as npn, max(ps.comp_pct) as comp_pct
      from public.ethos_sheet_person_state ps
     where ps.comp_pct is not null
     group by 1
  ), al as (
    select coalesce(t.canonical_id, a.id) as canon, a.id,
           coalesce(p.full_name, a.display_name) as nm,
           a.license_status::text as ls, a.status::text as st, coalesce(a.is_deactivated, false) as off,
           coalesce(t.roster_excluded, false) as excluded,
           coalesce(a.manager_id, a.switched_to_manager_id, a.invited_by_manager_id) as parent_raw,
           (a.created_at at time zone 'America/Phoenix')::date as created_on,
           (ea.agent_id is not null or sl.npn is not null or bn.npn is not null) as ev,
           sl.comp_level as sheet_lvl, cl.comp_level as callsheet_lvl, fs.comp_pct as fresh_pct
      from public.agents a
      left join public.mv_agent_truth t on t.agent_id = a.id
      left join public.profiles p on p.id = a.user_id
      cross join lateral (
        select nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as npn
      ) n
      left join ev_agent ea on ea.agent_id = a.id
      left join sheet_levels sl on sl.npn = n.npn
      left join fresh_sheet fs on fs.npn = n.npn
      left join book_npn bn on bn.npn = n.npn
      left join callsheet_level cl on cl.agent_id = a.id
     where p_canons is null or coalesce(t.canonical_id, a.id) = any(p_canons)
  ), g as (
    select al.canon,
           max(al.nm) as name,
           bool_or(al.ls = 'licensed') as licensed,
           bool_or(al.ev) as ethos,
           bool_and(al.excluded) as roster_excluded,
           bool_or(al.st = 'active' and not al.off and not al.excluded) as active,
           (array_agg(al.parent_raw order by (al.id = al.canon) desc) filter (where al.parent_raw is not null))[1] as parent_raw,
           min(al.created_on) as joined_on,
           coalesce(max(al.sheet_lvl), max(al.callsheet_lvl)) as sheet_level,
           max(al.fresh_pct) as fresh_pct
      from al
     group by al.canon
  )
  select g.canon, g.name, g.licensed, g.ethos,
         not (g.licensed and g.ethos) as referral_lane,
         case when x.by_person then r.contract_pct else x.sheet_pct end as pct,
         case when x.by_person then r.contract_provenance
              when x.sheet_pct is not null then 'ethos_sheet' else 'unknown' end as provenance,
         g.sheet_level, g.roster_excluded, g.active,
         coalesce(pt.canonical_id, g.parent_raw) as manager,
         g.joined_on,
         x.sheet_pct
    from g
    left join public.mv_agent_truth r on r.agent_id = g.canon
    left join public.mv_agent_truth pt on pt.agent_id = g.parent_raw
    cross join lateral (
      -- The Ethos comp level: the fresh workbook first, then the older sheet copy or the call sheet.
      select coalesce(g.fresh_pct, case when g.sheet_level ~ '^Level [0-9]+$'
                                        then 60 + (substring(g.sheet_level from '([0-9]+)')::int - 12) * 5 end)::numeric as sheet_pct,
             -- A rate someone set on the site is a comp decision and stands. A carrier average or an AgentLink
             -- carrier maximum is another carrier's contract, not an Ethos comp, and is never used here.
             (r.contract_pct is not null
               and coalesce(r.contract_provenance, 'unknown') <> 'unknown'
               and r.contract_provenance <> 'carrier_avg'
               and r.contract_provenance not like 'agentlink_carrier_max%') as by_person
    ) x;
$function$;

-- 2. Ledger. amount is now what is paid on that line's date; adv_months and clawback are new columns.
drop function if exists public.galaxy_money_ledger(uuid[]);
create function public.galaxy_money_ledger(p_earners uuid[] default null)
returns table(
  earner uuid, kind text, d date, seller uuid, via uuid, row_key text, origin text,
  client_name text, carrier text, ap numeric, rate numeric, amount numeric,
  lost boolean, lost_on date, paid_out boolean, adv_months integer, clawback numeric
)
language sql
stable security definer
set search_path to ''
as $function$
  with rates as materialized (
    -- One rate per agent, by the Ethos comp rule in galaxy_money_lanes. 60 is the Ethos starting level.
    select l.canon, coalesce(l.pct, 60)::numeric as pct from public.galaxy_money_lanes(null) l
  ), prod as materialized (
    select t.row_key, t.origin, t.agent_id as seller, t.raw_agent_id, t.client_name, t.carrier,
           t.policy_number, t.annual_premium as ap, t.posted_date as d, t.status
      from public.mv_production_comp_truth t
     where t.annual_premium is not null and t.posted_date is not null
  ), flagged as materialized (
    select p.*,
           coalesce(public.fn_commissions_loss_kind(p.status), dl.loss_kind, bl.loss_kind) as loss_kind,
           coalesce(dl.loss_on, bl.loss_on) as loss_on,
           (regexp_replace(lower(btrim(coalesce(p.status, ''))), '[^a-z]+', '_', 'g') in ('active', 'in_force', 'issued_paid', 'paid')
             or coalesce(dl.paid, false) or coalesce(bl.paid, false)) as paid_out
      from prod p
      left join lateral (
        select coalesce(public.fn_commissions_loss_kind(d.policy_status_standard),
                        public.fn_commissions_loss_kind(d.status),
                        public.fn_commissions_loss_kind(d.chargeback_status)) as loss_kind,
               (coalesce(d.chargeback_at, d.status_updated_at) at time zone 'America/Phoenix')::date as loss_on,
               regexp_replace(lower(btrim(coalesce(d.policy_status_standard, ''))), '[^a-z]+', '_', 'g')
                 in ('active', 'in_force', 'issued_paid', 'paid') as paid
          from public.deals d
         where d.id = case
                 when p.origin = 'apex_native' and p.row_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then p.row_key::uuid
                 when p.origin = 'shared_deal' and substr(p.row_key, 13) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then substr(p.row_key, 13)::uuid
               end
      ) dl on true
      left join lateral (
        select public.fn_commissions_loss_kind(b.status_bucket) as loss_kind,
               coalesce(b.lost_on, b.status_changed_on, b.last_seen_on) as loss_on,
               b.status_bucket in ('active', 'claim') as paid
          from public.carrier_book_policies b
         where p.policy_number is not null
           and b.policy_key = public.fn_carrier_pn_key(p.policy_number)
           and lower(b.carrier) = case lower(btrim(coalesce(p.carrier, ''))) when 'combined' then 'chubb'
                                       else lower(btrim(coalesce(p.carrier, ''))) end
         -- No agent guard on purpose: a policy is often written under another agent's code (an unlicensed
         -- agent's referral, or a producer whose own contract was still pending). Policy number + carrier is
         -- unique in the book, and a lapse or a paid policy counts the same whoever's code carried it.
         order by (coalesce((select t.canonical_id from public.mv_agent_truth t where t.agent_id = b.agent_id), b.agent_id) = p.seller) desc nulls last
         limit 1
      ) bl on true
  ), hops as materialized (
    select h.root, h.member, h.first_hop
      from public.mv_hierarchy_hops h
     where h.root <> h.member
       and (p_earners is null or h.root = any(p_earners))
  ), full_year as materialized (
    -- The full first-year amount on each line: premium x the earner's rate (own deals) or x the spread to the
    -- DIRECT report on the path to the seller (overrides, and the Vantage daily gap above the Vantage head).
    select f.seller as earner, 'direct'::text as kind, f.d, f.seller, null::uuid as via, f.row_key, f.origin,
           f.client_name, f.carrier, f.ap,
           coalesce(r.pct, 60) as rate,
           f.ap * coalesce(r.pct, 60) / 100.0 as full_amount,
           f.loss_kind is not null as lost, coalesce(f.loss_on, f.d) as lost_on, f.paid_out
      from flagged f
      left join rates r on r.canon = f.seller
     where f.seller is not null
       and f.origin <> 'external_daily_gap'
       and (p_earners is null or f.seller = any(p_earners))
    union all
    select h.root, 'override'::text, f.d, f.seller, h.first_hop, f.row_key, f.origin, null::text, f.carrier, f.ap,
           greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0),
           f.ap * greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0) / 100.0,
           f.loss_kind is not null, coalesce(f.loss_on, f.d), f.paid_out
      from flagged f
      join hops h on h.member = f.seller
      left join rates rr on rr.canon = h.root
      left join rates rh on rh.canon = h.first_hop
      left join public.mv_agent_truth rs on rs.agent_id = f.seller
     where f.origin <> 'external_daily_gap'
       and not coalesce(rs.roster_excluded, false)
       and coalesce(rr.pct, 60) > coalesce(rh.pct, 60)
    union all
    select h.root, 'gap'::text, f.d, null::uuid, h.first_hop, f.row_key, f.origin, null::text, null::text, f.ap,
           greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0),
           f.ap * greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0) / 100.0,
           false, f.d, false
      from flagged f
      join hops h on h.member = '431dff0d-7c82-4134-a85e-457e5226fc7f'::uuid
      left join rates rr on rr.canon = h.root
      left join rates rh on rh.canon = h.first_hop
     where f.origin = 'external_daily_gap'
       and public.fn_agent_subagency(f.raw_agent_id) = 'vantage'
       and coalesce(rr.pct, 60) > coalesce(rh.pct, 60)
  ), principal as materialized (
    select galaxy_operations.ethos_direct_principal_agent() as id
  ), terms as materialized (
    select y.*, galaxy_operations.advance_months(y.earner = p.id) as adv
      from full_year y cross join principal p
  )
  -- Paid when the deal posts: the earner's advance months out of twelve. A lost policy takes that advance back.
  select t.earner, t.kind, t.d, t.seller, t.via, t.row_key, t.origin, t.client_name, t.carrier, t.ap, t.rate,
         t.full_amount * t.adv / 12.0,
         t.lost, t.lost_on, t.paid_out, t.adv,
         case when t.lost then t.full_amount * t.adv / 12.0 else 0 end
    from terms t
  union all
  -- The months after the advance, one twelfth each on its month mark, and only on a policy that a carrier
  -- record or the deal itself shows in force. No record either way pays nothing here: most older policies
  -- have no status on file, and money that cannot be backed is not shown as earned.
  select t.earner, t.kind || '_trail', (t.d + make_interval(months => k.n))::date, t.seller, t.via, t.row_key, t.origin,
         t.client_name, t.carrier, t.ap, t.rate,
         t.full_amount / 12.0,
         false, t.lost_on, true, t.adv, 0::numeric
    from terms t
    cross join lateral generate_series(t.adv, 11) as k(n)
   where t.kind in ('direct', 'override')
     and t.paid_out and not t.lost
     and (t.d + make_interval(months => k.n))::date <= (now() at time zone 'America/Phoenix')::date;
$function$;

revoke all on function public.galaxy_money_lanes(uuid[]) from public, anon, authenticated;
revoke all on function public.galaxy_money_ledger(uuid[]) from public, anon, authenticated;
grant execute on function public.galaxy_money_lanes(uuid[]) to service_role;
grant execute on function public.galaxy_money_ledger(uuid[]) to service_role;

-- 3. The agent money board: chargebacks take back the advance; the owner's screens also get advance_months.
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
    'rows', v_rows,
    'people', v_people,
    'recent', v_recent
  );
end;
$function$;

-- 4. The owner's top-earners board: later months count in their lane; pay-rate flags read the fresh workbook.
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
           coalesce(p.deals, 0) as deals, coalesce(p.own_ap, 0) as own_ap, coalesce(p.team_ap, 0) as team_ap,
           p.last_deal_on
      from lanes l
      left join per p on p.earner = l.canon
      left join lanes m on m.canon = l.manager
  ), scored as (
    select b.*, (b.direct + b.override + b.referral) as gross,
           (b.direct + b.override + b.referral - b.chargebacks) as net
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
        'not_earning', count(*) filter (where s.gross = 0 and s.active and s.licensed and not s.is_owner),
        'licensed_active', count(*) filter (where s.active and s.licensed and not s.is_owner))
      from scored s),
    'earners', coalesce((select jsonb_agg(to_jsonb(x) order by x.net desc, x.gross desc) from (
        select s.canon as id, s.name, s.is_owner, s.licensed, s.referral_lane, s.pct, s.sheet_level,
               public.fn_ethos_level_for_pct(coalesce(s.pct, 60)) as ethos_level, s.manager_name,
               round(s.direct, 2) as direct, round(s.override, 2) as override, s.referral, s.referral_pending,
               round(s.chargebacks, 2) as chargebacks, round(s.gross, 2) as gross, round(s.net, 2) as net,
               round(s.prev_gross, 2) as prev_gross, round(s.lifetime, 2) as lifetime,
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

-- 5. Commissions tab: priced like the money board (same rate, same advance).
CREATE OR REPLACE FUNCTION public.commissions_dashboard(p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '20s'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_month_start date := date_trunc('month', (now() at time zone 'America/Phoenix')::date)::date;
  v_year_start date := date_trunc('year', (now() at time zone 'America/Phoenix')::date)::date;
  v_agent uuid;
  v_canon uuid;
  v_ids uuid[];
  v_name text;
  v_npn text;
  v_rate numeric;
  v_prov text;
  v_rate_on_file boolean;
  v_adv integer;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_agent_id is not null then
    if not public.apex_can_read_agent(p_agent_id) then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    v_agent := p_agent_id;
  else
    select a.id into v_agent
      from public.agents a
     where a.user_id = v_uid
     order by (a.canonical_agent_id is null) desc, a.created_at
     limit 1;
    if v_agent is null then
      return jsonb_build_object('ok', false, 'reason', 'no_agent_record', 'as_of', now());
    end if;
  end if;

  with canon as (
    select coalesce((select m.canonical_agent_id from public.v_agent_canonical_map m where m.agent_id = v_agent), v_agent) as cid
  )
  select (select cid from canon), array_agg(distinct x) into v_canon, v_ids
    from (
      select cid from canon
      union select m.agent_id from public.v_agent_canonical_map m where m.canonical_agent_id = (select cid from canon)
      union select v_agent
    ) s(x);

  select coalesce(nullif(btrim(a.display_name), ''), nullif(btrim(p.full_name), ''), 'Agent'),
         nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '')
    into v_name, v_npn
    from public.agents a
    left join public.profiles p on p.id = a.profile_id
   where a.id = v_agent;

  -- The same rate and the same advance the money board uses, so the two tabs price a deal alike.
  select max(l.pct), max(l.provenance) filter (where l.pct is not null)
    into v_rate, v_prov
    from public.galaxy_money_lanes(v_ids) l;
  v_rate_on_file := v_rate is not null;
  if not v_rate_on_file then v_prov := 'unknown'; end if;
  v_adv := galaxy_operations.advance_months(v_canon);

  with feeds as materialized (
    select f.carrier as source_carrier,
           case when f.carrier = 'Chubb' then 'Combined' else f.carrier end as carrier,
           f.last_ok_at,
           (f.last_ok_at at time zone 'America/Phoenix')::date as last_read_on,
           case
             when f.last_error_at is not null and (f.last_ok_at is null or f.last_error_at > f.last_ok_at) then 'failed'
             when f.last_ok_at is null then 'unknown'
             when f.last_ok_at <= now() - interval '72 hours' then 'stale'
             else 'fresh'
           end as feed_state
      from public.v_carrier_book_freshness f
  ), known_npns as materialized (
    select nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as npn,
           coalesce(m.canonical_agent_id, a.id) as canonical_id
      from public.agents a
      left join public.v_agent_canonical_map m on m.agent_id = a.id
  ), verified_npns as (
    select npn
      from known_npns
     where npn is not null
     group by npn
    having count(distinct canonical_id) = 1 and bool_and(canonical_id = v_canon)
  ), net as materialized (
    select t.row_key, t.posted_date, t.client_name, t.carrier, t.product, t.policy_number, t.annual_premium,
           t.status, t.origin, t.agent_id, t.raw_agent_id,
           case when v_rate_on_file then t.annual_premium * v_rate / 100.0 * v_adv / 12.0 end as est
      from public.v_production_comp_truth t
     where (t.agent_id = any(v_ids) or t.raw_agent_id = any(v_ids))
       and t.origin is distinct from 'external_daily_gap'
       and t.posted_date >= v_today - 400
  ), lifecycle_sources as materialized (
    select d.id::text as row_key,
           (d.posted_at at time zone 'America/Phoenix')::date as posted_date,
           nullif(btrim(concat_ws(' ', d.client_first_name, d.client_last_name)), '') as client_name,
           c.name as carrier, d.product_sold as product, d.policy_number, d.annual_premium,
           coalesce(nullif(btrim(d.policy_status_standard), ''), d.status) as status,
           'apex_native'::text as origin, d.agent_id, d.agent_id as raw_agent_id, 1 as priority,
           k.loss_kind,
           h.reason as loss_detail,
           case when k.loss_kind is not null then
             (coalesce(h.created_at, d.status_updated_at, d.chargeback_at) at time zone 'America/Phoenix')::date
           end as loss_on
      from public.deals d
      left join public.carriers c on c.id = d.carrier_id
      cross join lateral (
        select coalesce(public.fn_commissions_loss_kind(d.policy_status_standard),
                        public.fn_commissions_loss_kind(d.status),
                        public.fn_commissions_loss_kind(d.chargeback_status)) as loss_kind
      ) k
      left join lateral (
        select h.reason, h.created_at
          from public.deal_status_history h
         where h.deal_id = d.id and public.fn_commissions_loss_kind(h.to_status) = k.loss_kind
         order by h.deal_version desc nulls last, h.created_at desc, h.id
         limit 1
      ) h on k.loss_kind is not null
     where d.agent_id = any(v_ids) and d.source = 'apex_native'
       and d.posted_at >= ((v_today - 400)::timestamp at time zone 'America/Phoenix')
    union all
    select b.deal_key, b.posted_date, b.client_name, b.carrier, b.product, b.policy_number, b.annual_premium,
           b.status, 'agentlink', b.agent_id, b.agent_id, 2,
           public.fn_commissions_loss_kind(b.status), null::text,
           case when public.fn_commissions_loss_kind(b.status) is not null
             then (b.imported_at at time zone 'America/Phoenix')::date end
      from public.v_agentlink_book_scoped b
     where b.agent_id = any(v_ids) and b.posted_date >= v_today - 400
    union all
    select 'external-deal:' || e.source || ':' || e.external_ref, e.posted_date, null::text,
           e.carrier, e.product, e.policy_number, e.annual_premium, e.status, 'discord_external', e.agent_id, e.agent_id, 3,
           public.fn_commissions_loss_kind(e.status), null::text,
           case when public.fn_commissions_loss_kind(e.status) is not null
             then (e.updated_at at time zone 'America/Phoenix')::date end
      from public.production_external_deals e
     where e.agent_id = any(v_ids) and e.posted_date >= v_today - 400
       and lower(btrim(e.status)) is distinct from 'duplicate'
       and left(e.source, 8) <> 'carrier_'
    union all
    select 'external-deal:carrier_' || lower(p.carrier) || ':' || p.carrier || ':' || p.policy_key,
           coalesce(p.sold_on, p.first_seen_on), p.client_name, f.carrier, p.product, p.policy_number,
           p.annual_premium, p.status_bucket, 'carrier_portal', v_canon, v_canon, 4,
           public.fn_commissions_loss_kind(p.status_bucket), p.close_reason,
           case when public.fn_commissions_loss_kind(p.status_bucket) is not null
             then coalesce(p.lost_on, p.status_changed_on, p.last_seen_on) end
      from public.carrier_book_policies p
      join feeds f on f.source_carrier = p.carrier
      join verified_npns n on n.npn = nullif(regexp_replace(coalesce(p.agent_npn, ''), '[^0-9]', '', 'g'), '')
     where (p.agent_id is null or p.agent_id = any(v_ids))
       and coalesce(p.sold_on, p.first_seen_on) >= v_today - 400
  ), inputs as (
    select s.* from lifecycle_sources s
    union all
    select n.row_key, n.posted_date, n.client_name, n.carrier, n.product, n.policy_number, n.annual_premium,
           n.status, n.origin, n.agent_id, n.raw_agent_id, 5,
           case when n.origin <> 'discord_external' or left(n.row_key, 22) <> 'external-deal:carrier_'
             then public.fn_commissions_loss_kind(n.status) end,
           null::text, null::date
      from net n
     where n.origin is distinct from 'apex_native'
       and not exists (select 1 from lifecycle_sources s where s.row_key = n.row_key)
  ), keyed as (
    select i.*,
           case lower(btrim(i.carrier)) when 'combined' then 'chubb' else nullif(lower(btrim(i.carrier)), '') end as carrier_key,
           public.fn_carrier_pn_key(i.policy_number) as policy_key
      from inputs i
  ), ranked as (
    select k.*,
           row_number() over policy_rows as display_rank,
           first_value(k.loss_kind) over evidence as recorded_loss,
           first_value(k.loss_detail) over evidence as recorded_detail,
           first_value(k.loss_on) over evidence as recorded_on,
           first_value(k.origin) over evidence as recorded_source
      from keyed k
      window policy_group as (
        partition by k.carrier_key, k.policy_key,
          case when k.carrier_key is null or k.policy_key is null then k.row_key end,
          coalesce((select m.canonical_agent_id from public.v_agent_canonical_map m where m.agent_id = k.agent_id),
                   k.agent_id, k.raw_agent_id)
      ), policy_rows as (policy_group order by k.priority, k.posted_date desc, k.row_key),
         evidence as (policy_group order by (k.loss_kind is null), k.priority, k.loss_on desc nulls last, k.row_key)
  ), matched as (
    select t.row_key, t.posted_date, t.client_name, t.carrier, t.product, t.policy_number,
           t.annual_premium, t.status as deal_status, t.origin,
           nprod.est, t.recorded_loss, t.recorded_detail, t.recorded_on, t.recorded_source,
           f.carrier as feed_carrier, f.feed_state, f.last_read_on,
           t.policy_key, p.policy_key is not null as portal_has_policy,
           coalesce(((n.npn is not null and (p.agent_id is null or p.agent_id = any(v_ids)))
                     or exists (select 1 from public.deals sd
                                 where sd.id = p.site_deal_id and sd.agent_id = any(v_ids)
                                   and lower(coalesce(sd.status, '')) not in ('draft', 'duplicate')))
             and (t.agent_id is null or t.agent_id = any(v_ids))
             and (t.raw_agent_id is null or t.raw_agent_id = any(v_ids)), false) as identity_verified,
           p.carrier as book_carrier, p.status_bucket, p.status_raw, p.status_changed_on,
           p.issued_on, p.lost_on, p.close_reason, p.last_seen_on
      from ranked t
      left join net nprod on nprod.row_key = t.row_key and nprod.origin = t.origin
      left join feeds f on lower(f.source_carrier) = t.carrier_key
      left join public.carrier_book_policies p on p.carrier = f.source_carrier and p.policy_key = t.policy_key
      left join verified_npns n on n.npn = nullif(regexp_replace(coalesce(p.agent_npn, ''), '[^0-9]', '', 'g'), '')
     where t.display_rank = 1
  ), assessed as (
    select m.*,
           case
             when m.feed_carrier is null then null
             when m.feed_state = 'unknown' then 'feed_unknown'
             when m.policy_key is null then 'missing_policy'
             when m.feed_state = 'failed' and not m.portal_has_policy then 'feed_failed'
             when m.feed_state = 'stale' and not m.portal_has_policy then 'feed_stale'
             when m.portal_has_policy and not m.identity_verified then 'identity_unverified'
             when m.portal_has_policy and m.last_seen_on < m.last_read_on then 'policy_not_observed'
             when m.portal_has_policy and coalesce(m.status_bucket, '') not in (
               'active', 'claim', 'pending', 'started', 'at_risk', 'lapsed', 'not_taken', 'abandoned',
               'declined', 'withdrawn', 'cancelled'
             ) then 'status_unknown'
           end as unresolved_reason
      from matched m
  ), outcomes as (
    select a.*,
           case
             when a.identity_verified and a.unresolved_reason is null
               and a.status_bucket in ('active', 'claim', 'pending', 'started', 'at_risk') then null
             when a.identity_verified and public.fn_commissions_loss_kind(a.status_bucket) is not null then 'carrier_portal'
             when a.recorded_loss is not null then a.recorded_source
           end as loss_source
      from assessed a
  ), rows as materialized (
    select a.row_key, a.posted_date, a.client_name, a.carrier, a.product, a.policy_number, a.annual_premium,
           a.deal_status, a.origin, a.feed_carrier, a.last_read_on, a.unresolved_reason, a.loss_source,
           case when a.loss_source is null then a.est end as est,
           case when a.identity_verified and public.fn_commissions_loss_kind(a.status_bucket) is not null
                  then public.fn_commissions_loss_kind(a.status_bucket)
                when a.loss_source is not null then a.recorded_loss end as loss_kind,
           case when a.identity_verified and public.fn_commissions_loss_kind(a.status_bucket) is not null
                  then a.close_reason
                when a.loss_source is not null then a.recorded_detail end as loss_detail,
           case when a.identity_verified and public.fn_commissions_loss_kind(a.status_bucket) is not null
                  then coalesce(a.lost_on, a.status_changed_on, a.last_seen_on)
                when a.loss_source is not null then a.recorded_on end as loss_observed_on,
           case when a.unresolved_reason is null and a.identity_verified then a.book_carrier end as book_carrier,
           case when a.unresolved_reason is null and a.identity_verified then a.status_bucket end as status_bucket,
           case when a.unresolved_reason is null and a.identity_verified then a.status_raw end as status_raw,
           case when a.unresolved_reason is null and a.identity_verified then a.status_changed_on end as status_changed_on,
           case when a.unresolved_reason is null and a.identity_verified then a.issued_on end as issued_on,
           case when a.unresolved_reason is null and a.identity_verified then a.lost_on end as lost_on,
           case when a.unresolved_reason is null and a.identity_verified then a.close_reason end as close_reason
      from outcomes a
  ), laned as (
    select r.*,
           case
             when r.loss_kind is not null then 'lost'
             when r.status_bucket in ('active', 'claim') then 'in_force'
             when r.status_bucket in ('pending', 'started', 'at_risk') then 'pending'
             when r.feed_carrier is null then 'no_feed'
             when r.unresolved_reason is not null then 'unresolved'
             when r.posted_date >= r.last_read_on or r.posted_date > v_today - 14 then 'awaiting_feed'
             else 'not_in_feed'
           end as lane
      from rows r
  ), year as (
    select * from laned where posted_date >= v_today - 365
  ), chargeback_rows as materialized (
    select c.carrier, c.source, c.ref_id, c.policy_number, c.amount, c.original_amount,
           c.chargeback_on, c.reason, c.status, c.last_seen_on,
           nullif(lower(btrim(c.status)), '') as status_key
      from public.carrier_book_chargebacks c
     where c.agent_id = any(v_ids)
        or (v_npn is not null and regexp_replace(coalesce(c.agent_npn, ''), '[^0-9]', '', 'g') = v_npn)
  ), debt_reads as (
    select carrier, max(last_seen_on) as observed_on
      from public.carrier_book_chargebacks
     where source = 'debt_outstanding'
     group by carrier
  ), observed_debt as (
    select coalesce(f.carrier, c.carrier) as carrier, r.observed_on,
           case when count(*) filter (where c.status_key is null or c.status_key not in (
             'outstanding', 'open', 'recovered', 'cleared', 'paid', 'resolved', 'closed'
           )) = 0 then coalesce(sum(c.amount) filter (where c.status_key in ('outstanding', 'open')), 0) end as amount,
           coalesce(f.feed_state = 'fresh' and f.last_read_on = r.observed_on, false) as current_read
      from chargeback_rows c
      join debt_reads r on r.carrier = c.carrier and r.observed_on = c.last_seen_on
      left join feeds f on f.source_carrier = c.carrier
     where c.source = 'debt_outstanding'
     group by coalesce(f.carrier, c.carrier), r.observed_on, f.feed_state, f.last_read_on
  )
  select jsonb_build_object(
    'ok', true,
    'as_of', now(),
    'today', v_today,
    'outcomes_since', v_today - 365,
    'agent', jsonb_build_object(
      'agent_id', v_agent, 'name', v_name, 'npn', v_npn,
      'rate_pct', v_rate, 'rate_provenance', v_prov, 'rate_on_file', v_rate_on_file,
      'record_ids', to_jsonb(v_ids)),
    'kpis', (
      select jsonb_build_object(
        'mtd_est', sum(est) filter (where posted_date >= v_month_start),
        'mtd_deals', count(*) filter (where posted_date >= v_month_start),
        'mtd_ap', coalesce(sum(annual_premium) filter (where posted_date >= v_month_start), 0),
        'last_month_est', sum(est) filter (where posted_date >= (v_month_start - interval '1 month')::date and posted_date < v_month_start),
        'last_month_deals', count(*) filter (where posted_date >= (v_month_start - interval '1 month')::date and posted_date < v_month_start),
        'ytd_est', sum(est) filter (where posted_date >= v_year_start),
        'ytd_deals', count(*) filter (where posted_date >= v_year_start),
        'ytd_ap', coalesce(sum(annual_premium) filter (where posted_date >= v_year_start), 0),
        'deals_12m', count(*) filter (where posted_date >= v_today - 365),
        'ap_12m', coalesce(sum(annual_premium) filter (where posted_date >= v_today - 365), 0),
        'est_12m', sum(est) filter (where posted_date >= v_today - 365),
        'lanes', (select jsonb_build_object(
          'in_force', jsonb_build_object('n', count(*) filter (where lane = 'in_force'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'in_force'), 0), 'est', sum(est) filter (where lane = 'in_force')),
          'pending', jsonb_build_object('n', count(*) filter (where lane = 'pending'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'pending'), 0), 'est', sum(est) filter (where lane = 'pending')),
          'awaiting_feed', jsonb_build_object('n', count(*) filter (where lane = 'awaiting_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'awaiting_feed'), 0), 'est', sum(est) filter (where lane = 'awaiting_feed')),
          'unresolved', jsonb_build_object('n', count(*) filter (where lane = 'unresolved'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'unresolved'), 0), 'est', sum(est) filter (where lane = 'unresolved')),
          'lost', jsonb_build_object('n', count(*) filter (where lane = 'lost'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'lost'), 0), 'est', null::numeric),
          'not_in_feed', jsonb_build_object('n', count(*) filter (where lane = 'not_in_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'not_in_feed'), 0), 'est', sum(est) filter (where lane = 'not_in_feed')),
          'no_feed', jsonb_build_object('n', count(*) filter (where lane = 'no_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'no_feed'), 0), 'est', sum(est) filter (where lane = 'no_feed')))
          from year))
      from net),
    'losses', (
      select coalesce(jsonb_agg(to_jsonb(loss) order by loss.count desc, loss.kind), '[]'::jsonb)
        from (
          select loss_kind as kind, count(*) as count, sum(annual_premium) as known_ap,
                 count(*) filter (where annual_premium is null) as missing_ap
            from year where loss_kind is not null group by loss_kind
        ) loss),
    'months', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'month', to_char(m.m, 'YYYY-MM'),
               'deals', coalesce(x.deals, 0), 'ap', coalesce(x.ap, 0), 'est', x.est,
               'est_in_force', x.est_in_force, 'est_pending', x.est_pending, 'est_lost', x.est_lost, 'est_unknown', x.est_unknown)
             order by m.m), '[]'::jsonb)
        from generate_series(date_trunc('month', v_today)::date - interval '11 months', date_trunc('month', v_today)::date, interval '1 month') m(m)
        left join (
          select date_trunc('month', n.posted_date)::date as mm, count(*) as deals,
                 sum(n.annual_premium) as ap, sum(n.est) as est,
                 sum(n.est) filter (where d.lane = 'in_force') as est_in_force,
                 sum(n.est) filter (where d.lane = 'pending') as est_pending,
                 sum(n.est) filter (where d.lane = 'lost') as est_lost,
                 sum(n.est) filter (where d.lane is null or d.lane not in ('in_force', 'pending', 'lost')) as est_unknown
            from net n left join laned d on d.row_key = n.row_key and d.origin = n.origin
           group by 1
        ) x on x.mm = m.m::date),
    'deals', (
      select coalesce(jsonb_agg(to_jsonb(d) order by d.posted_date desc nulls last, d.row_key), '[]'::jsonb)
        from (
          select row_key, posted_date, client_name, carrier, product, policy_number, annual_premium, est, deal_status, origin, lane,
                 book_carrier, status_bucket, status_raw, status_changed_on, issued_on, lost_on, close_reason, unresolved_reason,
                 loss_kind, loss_detail, loss_observed_on, loss_source
            from laned
           order by posted_date desc nulls last, row_key
        ) d),
    'chargebacks', (
      select coalesce(jsonb_agg(to_jsonb(c) order by c.chargeback_on desc nulls last, c.id), '[]'::jsonb)
        from (
          select carrier || ':' || source || ':' || ref_id as id, carrier, source, policy_number, amount,
                 original_amount, chargeback_on, reason,
                 case when source <> 'comp_ledger' then status end as status
            from chargeback_rows
           where source in ('comp_ledger', 'debt_outstanding', 'debt_recovery')
           order by chargeback_on desc nulls last, carrier, source, ref_id
           limit 50
        ) c),
    -- Keep the previous field usable during rollout. It contains observed
    -- debt only and the current UI uses the dated per-carrier balances below.
    'chargeback_open_total', (select sum(amount) from observed_debt),
    'chargeback_summary', jsonb_build_object(
      'recorded', (select jsonb_build_object('count', count(*), 'amount', coalesce(sum(amount), 0))
                     from chargeback_rows where source = 'comp_ledger'),
      'outstanding', (select coalesce(jsonb_agg(jsonb_build_object(
                       'carrier', carrier, 'observed_on', observed_on, 'amount', amount,
                       'current', current_read and amount is not null
                     ) order by carrier), '[]'::jsonb) from observed_debt),
      'recoveries', (select case when count(*) > 0 then jsonb_build_object('count', count(*), 'amount', sum(amount)) end
                       from chargeback_rows where source = 'debt_recovery')),
    'ethos', (
      select to_jsonb(e)
        from (
          select snapshot_on, issued_annual_premium, inforce_issued_premium, persistency_m4, persistency_m7, persistency_m13,
                 outstanding_chargeback, on_advanced_pay
            from public.ethos_live_production e
           where v_npn is not null and regexp_replace(coalesce(e.npn, ''), '[^0-9]', '', 'g') = v_npn
           order by snapshot_on desc
           limit 1
        ) e),
    'book', jsonb_build_object(
      'last_run_at', (select max(last_ok_at) from feeds),
      'last_read_on', (select max(last_read_on) from feeds),
      'carriers', (select coalesce(jsonb_agg(carrier order by carrier), '[]'::jsonb) from feeds),
      'feeds', (select coalesce(jsonb_agg(jsonb_build_object(
        'carrier', carrier, 'last_read_on', last_read_on, 'state', feed_state
      ) order by carrier), '[]'::jsonb) from feeds)),
    'sources', jsonb_build_object(
      'commission_ledger_rows', (select count(*) from public.commission_ledger l where l.agent_id = any (v_ids)),
      'paid_feed', false)
  ) into v_result;

  return v_result;
end;
$function$;
