-- Galaxy money board (Sam, 2026-12-08): "calculate direct commissions, overrides... a chart they can click to
-- show after chargebacks... month, year, day, per hour... top earners so I can post and brag... flag agents who
-- aren't making money... a referral of $100 for each deal of an unlicensed agent when paid out."
--
-- Why new functions instead of finances_overview('mine'): the personal scope only ever holds the caller's own
-- rows, so the money hero that read it showed $0 overrides for every upline. These functions use the SAME
-- money model as scoped_production_scoreboard and finances_overview_base (do not change it here):
--   own production      = annual premium x the agent's contract rate (fn_agent_contract_pct, 60 when unknown)
--   override            = annual premium x greatest(your rate - your DIRECT report's rate, 0), first hop only
--   Vantage daily gap   = credited above the Vantage head at the same first-hop spread
-- New on top of that model:
--   chargebacks         = the full estimate on a policy the carrier or the deal record shows lost, dated the
--                         day the loss was recorded (falls back to the posted date)
--   referral lane       = unlicensed, or licensed with no Ethos evidence of any kind: $100 per deal, earned
--                         once the policy shows in force / paid, pending before that
-- Additive and idempotent: nothing existing is altered.

-- 1. One row per canonical agent: rate, licence, Ethos evidence, referral lane, Ethos sheet level.
drop function if exists public.galaxy_money_lanes();
create or replace function public.galaxy_money_lanes(p_canons uuid[] default null)
returns table(
  canon uuid, name text, licensed boolean, ethos boolean, referral_lane boolean,
  pct numeric, provenance text, sheet_level text, roster_excluded boolean, active boolean,
  manager uuid, joined_on date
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
  ), al as (
    select coalesce(t.canonical_id, a.id) as canon, a.id,
           coalesce(p.full_name, a.display_name) as nm,
           a.license_status::text as ls, a.status::text as st, coalesce(a.is_deactivated, false) as off,
           coalesce(t.roster_excluded, false) as excluded,
           coalesce(a.manager_id, a.switched_to_manager_id, a.invited_by_manager_id) as parent_raw,
           (a.created_at at time zone 'America/Phoenix')::date as created_on,
           (ea.agent_id is not null or sl.npn is not null or bn.npn is not null) as ev,
           sl.comp_level as sheet_lvl, cl.comp_level as callsheet_lvl
      from public.agents a
      left join public.mv_agent_truth t on t.agent_id = a.id
      left join public.profiles p on p.id = a.user_id
      cross join lateral (
        select nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as npn
      ) n
      left join ev_agent ea on ea.agent_id = a.id
      left join sheet_levels sl on sl.npn = n.npn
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
           coalesce(max(al.sheet_lvl), max(al.callsheet_lvl)) as sheet_level
      from al
     group by al.canon
  )
  select g.canon, g.name, g.licensed, g.ethos,
         not (g.licensed and g.ethos) as referral_lane,
         r.contract_pct as pct,
         coalesce(r.contract_provenance, 'unknown') as provenance,
         g.sheet_level, g.roster_excluded, g.active,
         coalesce(pt.canonical_id, g.parent_raw) as manager,
         g.joined_on
    from g
    left join public.mv_agent_truth r on r.agent_id = g.canon
    left join public.mv_agent_truth pt on pt.agent_id = g.parent_raw;
$function$;

-- 2. Every earning line for the given earners (null = everyone). One line per production row per earner.
--    Reads mv_production_comp_truth + mv_agent_truth + mv_hierarchy_hops: the scoreboard's own cached set,
--    refreshed together every 5 minutes, so the two surfaces cannot drift apart.
create or replace function public.galaxy_money_ledger(p_earners uuid[] default null)
returns table(
  earner uuid, kind text, d date, seller uuid, via uuid, row_key text, origin text,
  client_name text, carrier text, ap numeric, rate numeric, amount numeric,
  lost boolean, lost_on date, paid_out boolean
)
language sql
stable security definer
set search_path to ''
as $function$
  with prod as materialized (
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
  )
  -- Own production at the seller's full rate.
  select f.seller, 'direct'::text, f.d, f.seller, null::uuid, f.row_key, f.origin, f.client_name, f.carrier, f.ap,
         coalesce(r.contract_pct, 60)::numeric,
         f.ap * coalesce(r.contract_pct, 60) / 100.0,
         f.loss_kind is not null, coalesce(f.loss_on, f.d), f.paid_out
    from flagged f
    left join public.mv_agent_truth r on r.agent_id = f.seller
   where f.seller is not null
     and f.origin <> 'external_daily_gap'
     and (p_earners is null or f.seller = any(p_earners))
  union all
  -- Layered override: the spread to the DIRECT report on the path to the seller, never to the seller.
  select h.root, 'override'::text, f.d, f.seller, h.first_hop, f.row_key, f.origin, null::text, f.carrier, f.ap,
         greatest(coalesce(rr.contract_pct, 60) - coalesce(rh.contract_pct, 60), 0)::numeric,
         f.ap * greatest(coalesce(rr.contract_pct, 60) - coalesce(rh.contract_pct, 60), 0) / 100.0,
         f.loss_kind is not null, coalesce(f.loss_on, f.d), f.paid_out
    from flagged f
    join hops h on h.member = f.seller
    left join public.mv_agent_truth rr on rr.agent_id = h.root
    left join public.mv_agent_truth rh on rh.agent_id = h.first_hop
    left join public.mv_agent_truth rs on rs.agent_id = f.seller
   where f.origin <> 'external_daily_gap'
     and not coalesce(rs.roster_excluded, false)
     and coalesce(rr.contract_pct, 60) > coalesce(rh.contract_pct, 60)
  union all
  -- Vantage unattributed daily gap, credited above the Vantage head at the first-hop spread.
  select h.root, 'gap'::text, f.d, null::uuid, h.first_hop, f.row_key, f.origin, null::text, null::text, f.ap,
         greatest(coalesce(rr.contract_pct, 60) - coalesce(rh.contract_pct, 60), 0)::numeric,
         f.ap * greatest(coalesce(rr.contract_pct, 60) - coalesce(rh.contract_pct, 60), 0) / 100.0,
         false, f.d, false
    from flagged f
    join hops h on h.member = '431dff0d-7c82-4134-a85e-457e5226fc7f'::uuid
    left join public.mv_agent_truth rr on rr.agent_id = h.root
    left join public.mv_agent_truth rh on rh.agent_id = h.first_hop
   where f.origin = 'external_daily_gap'
     and public.fn_agent_subagency(f.raw_agent_id) = 'vantage'
     and coalesce(rr.contract_pct, 60) > coalesce(rh.contract_pct, 60);
$function$;

-- 3. The signed-in agent's money board (or, for an admin or upline, one agent they may read).
--    rows = [day, kind, seller, via, deals, premium, rate, amount]; the page buckets them by day, month,
--    year or hour, so every view adds up to the same lines.
create or replace function public.galaxy_money_board(p_agent_id uuid default null)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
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
    select least(x.lost_on, v_today), 'cb_' || x.kind, x.seller, x.via, count(*)::int, sum(x.ap), x.rate, sum(x.amount)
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
      'downline', (select count(*)::int from public.mv_hierarchy_hops h where h.root = any(ids) and h.member <> h.root)),
    'rows', v_rows,
    'people', v_people,
    'recent', v_recent
  );
end;
$function$;

-- 4. Owner board: who made the most, who made nothing, and what everyone is making, for one date range.
create or replace function public.galaxy_owner_money_leaders(p_start date default null, p_end date default null)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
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
           coalesce(sum(e.amount) filter (where e.kind = 'direct' and e.d between v_start and v_end), 0) as direct,
           coalesce(sum(e.amount) filter (where e.kind in ('override', 'gap') and e.d between v_start and v_end), 0) as override,
           coalesce(sum(e.amount) filter (where e.lost and e.kind in ('direct', 'override')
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
    select l.canon, l.name, l.licensed, l.referral_lane, l.pct, l.sheet_level, l.active, l.roster_excluded,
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
        select s.canon as id, s.name, s.pct, s.sheet_level,
               60 + (substring(s.sheet_level from '([0-9]+)')::int - 12) * 5 as sheet_pct,
               round(s.lifetime, 2) as lifetime
          from scored s
         where s.sheet_level is not null and s.pct is not null and not s.is_owner and s.active
           and s.pct <> 60 + (substring(s.sheet_level from '([0-9]+)')::int - 12) * 5
           and s.last_deal_on >= v_today - 120
      ) x), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$function$;

revoke all on function public.galaxy_money_lanes(uuid[]) from public, anon, authenticated;
revoke all on function public.galaxy_money_ledger(uuid[]) from public, anon, authenticated;
revoke all on function public.galaxy_money_board(uuid) from public, anon;
revoke all on function public.galaxy_owner_money_leaders(date, date) from public, anon;
grant execute on function public.galaxy_money_board(uuid) to authenticated;
grant execute on function public.galaxy_owner_money_leaders(date, date) to authenticated;
grant execute on function public.galaxy_money_lanes(uuid[]) to service_role;
grant execute on function public.galaxy_money_ledger(uuid[]) to service_role;
