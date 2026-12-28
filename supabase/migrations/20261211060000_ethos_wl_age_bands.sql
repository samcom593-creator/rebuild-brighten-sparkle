-- Sam 2026-12-10: "update all the website's numbers" from the Ethos pull.
-- Ethos whole life (TruStage Advantage tawln, Banner SI banwlsi) pays 125% only for ages 60-80 at Sam's
-- level and 77.6% for 18-59 and 81-85 (Ethos compensation terms). The site paid every age the full rate.
-- 1. carrier_book_policies keeps the insured's age as Ethos reports it (age today) and the day it was read.
-- 2. fn_ethos_issue_age: age at sale from the agent's date of birth when it agrees with Ethos, else
--    Ethos's age less the years since the sale.
-- 3. galaxy_money_ledger scales the rate on those policies by 77.6/125 (every level, direct and override).
--    Every Finances surface (money board, owner leaders) reads this ledger.

alter table public.carrier_book_policies
  add column if not exists insured_age smallint,
  add column if not exists insured_age_on date;

create or replace function public.fn_ethos_issue_age(p_age integer, p_age_on date, p_dob date, p_sold date)
returns integer
language sql
immutable
set search_path to ''
as $$
  select case
    when p_sold is null then null
    when p_dob > date '1910-01-01' and p_dob < p_sold
         and (p_age is null or (p_age_on is not null
              and extract(year from age(p_age_on::timestamp, p_dob::timestamp))::int = p_age))
      then extract(year from age(p_sold::timestamp, p_dob::timestamp))::int
    when p_age is not null and p_age_on is not null
      then p_age - floor((p_age_on - p_sold) / 365.25)::int
  end
$$;

create or replace function public.fn_ethos_comp_band_factor(p_product text, p_issue_age integer)
returns numeric
language sql
immutable
set search_path to ''
as $$
  select case
    when lower(coalesce(p_product, '')) in ('tawln', 'banwlsi')
         and p_issue_age is not null and (p_issue_age < 60 or p_issue_age > 80)
      then 77.6 / 125.0
    else 1.0
  end
$$;

CREATE OR REPLACE FUNCTION public.carrier_book_ingest(p_carrier text, p_policies jsonb, p_chargebacks jsonb DEFAULT '[]'::jsonb, p_snapshot date DEFAULT ((now() AT TIME ZONE 'America/Phoenix'::text))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare x jsonb; v_key text; v_bucket text; v_old record; n_pol int := 0; n_cb int := 0; n_ev int := 0; v_rec jsonb;
begin
  if p_carrier not in ('Ethos','Chubb') then raise exception 'unknown carrier %', p_carrier; end if;
  if jsonb_typeof(p_policies) <> 'array' or jsonb_array_length(p_policies) < 3 then
    insert into public.carrier_book_runs(carrier, ok, note) values (p_carrier, false, 'refused: <3 policies');
    raise exception 'refusing a % ingest with fewer than 3 policies', p_carrier;
  end if;

  for x in select * from jsonb_array_elements(p_policies) loop
    v_key := coalesce(public.fn_carrier_pn_key(x->>'policy_number'), 'app:' || nullif(x->>'external_id',''));
    continue when v_key is null;
    v_bucket := public.fn_carrier_status_bucket(p_carrier, x->>'status_raw', x->>'status_pre', x->>'stage');
    select status_bucket, status_raw into v_old from public.carrier_book_policies where carrier = p_carrier and policy_key = v_key;

    insert into public.carrier_book_policies as t
      (carrier, policy_key, policy_number, external_id, underwriter, product, agent_name, agent_npn,
       client_name, status_raw, status_pre, stage, status_bucket, close_reason, monthly_premium,
       annual_premium, face_amount, sold_on, sold_on_basis, effective_on, first_seen_on, last_seen_on,
       status_changed_on, issued_on, lost_on, insured_age, insured_age_on)
    values (p_carrier, v_key, nullif(x->>'policy_number',''), nullif(x->>'external_id',''), nullif(x->>'underwriter',''),
       nullif(x->>'product',''), nullif(x->>'agent_name',''), nullif(x->>'agent_npn',''), nullif(x->>'client_name',''),
       nullif(x->>'status_raw',''), nullif(x->>'status_pre',''), nullif(x->>'stage',''), v_bucket, nullif(x->>'close_reason',''),
       nullif(x->>'monthly_premium','')::numeric,
       coalesce(nullif(x->>'annual_premium','')::numeric, nullif(x->>'monthly_premium','')::numeric * 12),
       nullif(x->>'face_amount','')::numeric,
       case when nullif(x->>'sold_on','')::date between date '2015-01-01' and p_snapshot + 1 then (x->>'sold_on')::date end,
       nullif(x->>'sold_on_basis',''),
       case when nullif(x->>'effective_on','')::date > date '2015-01-01' then (x->>'effective_on')::date end,
       p_snapshot, p_snapshot, p_snapshot,
       case when public.fn_carrier_bucket_placed(v_bucket) then p_snapshot end,
       case when v_bucket = 'lapsed' then p_snapshot end,
       case when x->>'insured_age' ~ '^[0-9]{1,3}$' and (x->>'insured_age')::int between 1 and 110 then (x->>'insured_age')::smallint end,
       case when x->>'insured_age' ~ '^[0-9]{1,3}$' and (x->>'insured_age')::int between 1 and 110 then p_snapshot end)
    on conflict (carrier, policy_key) do update set
       policy_number = excluded.policy_number, external_id = coalesce(excluded.external_id, t.external_id),
       underwriter = coalesce(excluded.underwriter, t.underwriter), product = coalesce(excluded.product, t.product),
       agent_name = coalesce(excluded.agent_name, t.agent_name), agent_npn = coalesce(excluded.agent_npn, t.agent_npn),
       client_name = coalesce(excluded.client_name, t.client_name), status_raw = excluded.status_raw,
       status_pre = excluded.status_pre, stage = excluded.stage, status_bucket = excluded.status_bucket,
       close_reason = excluded.close_reason,
       monthly_premium = coalesce(excluded.monthly_premium, t.monthly_premium),
       annual_premium = coalesce(excluded.annual_premium, t.annual_premium),
       face_amount = coalesce(excluded.face_amount, t.face_amount),
       -- a sold date only ever moves earlier, so a deal never hops forward a day
       sold_on = least(t.sold_on, excluded.sold_on), sold_on_basis = coalesce(t.sold_on_basis, excluded.sold_on_basis),
       effective_on = coalesce(excluded.effective_on, t.effective_on),
       last_seen_on = p_snapshot,
       status_changed_on = case when t.status_bucket is distinct from excluded.status_bucket then p_snapshot else t.status_changed_on end,
       issued_on = coalesce(t.issued_on, case when public.fn_carrier_bucket_placed(excluded.status_bucket) then p_snapshot end),
       lost_on = case when excluded.status_bucket = 'lapsed' then coalesce(t.lost_on, p_snapshot) else null end,
       -- Ethos reports the insured's age today; keep the latest reading with its date (fn_ethos_issue_age).
       insured_age = coalesce(excluded.insured_age, t.insured_age),
       insured_age_on = case when excluded.insured_age is not null then excluded.insured_age_on else t.insured_age_on end,
       updated_at = now();
    n_pol := n_pol + 1;

    if v_old.status_bucket is distinct from v_bucket then
      insert into public.carrier_book_status_events(carrier, policy_key, observed_on, from_bucket, to_bucket, from_raw, to_raw)
      values (p_carrier, v_key, p_snapshot, v_old.status_bucket, v_bucket, v_old.status_raw, x->>'status_raw')
      on conflict do nothing;
      n_ev := n_ev + 1;
    end if;
  end loop;

  for x in select * from jsonb_array_elements(coalesce(p_chargebacks,'[]'::jsonb)) loop
    continue when nullif(x->>'ref_id','') is null;
    insert into public.carrier_book_chargebacks as t
      (carrier, source, ref_id, policy_number, agent_name, agent_npn, amount, original_amount, chargeback_on, reason, status, first_seen_on, last_seen_on)
    values (p_carrier, x->>'source', x->>'ref_id', nullif(x->>'policy_number',''), nullif(x->>'agent_name',''),
            nullif(x->>'agent_npn',''), abs(coalesce(nullif(x->>'amount','')::numeric,0)),
            abs(nullif(x->>'original_amount','')::numeric), nullif(x->>'chargeback_on','')::date,
            nullif(x->>'reason',''), nullif(x->>'status',''), p_snapshot, p_snapshot)
    on conflict (carrier, source, ref_id) do update set
       amount = excluded.amount, original_amount = coalesce(excluded.original_amount, t.original_amount),
       chargeback_on = coalesce(excluded.chargeback_on, t.chargeback_on), reason = coalesce(excluded.reason, t.reason),
       status = excluded.status, agent_name = coalesce(excluded.agent_name, t.agent_name),
       agent_npn = coalesce(excluded.agent_npn, t.agent_npn), last_seen_on = p_snapshot;
    n_cb := n_cb + 1;
  end loop;

  v_rec := public.carrier_book_reconcile(true);
  insert into public.carrier_book_runs(carrier, ok, policies, chargebacks, note)
  values (p_carrier, true, n_pol, n_cb, v_rec::text);
  return jsonb_build_object('carrier', p_carrier, 'policies', n_pol, 'chargebacks', n_cb, 'status_changes', n_ev) || v_rec;
end $function$;

CREATE OR REPLACE FUNCTION public.galaxy_money_ledger(p_earners uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(earner uuid, kind text, d date, seller uuid, via uuid, row_key text, origin text, client_name text, carrier text, ap numeric, rate numeric, amount numeric, lost boolean, lost_on date, paid_out boolean, adv_months integer, clawback numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
             or coalesce(dl.paid, false) or coalesce(bl.paid, false)) as paid_out,
           -- Ethos whole life pays a reduced rate outside ages 60-80 (77.6% against 125% at Sam's level).
           public.fn_ethos_comp_band_factor(bl.product,
             public.fn_ethos_issue_age(bl.insured_age, bl.insured_age_on, dl.client_dob, coalesce(bl.sold_on, p.d))) as band
      from prod p
      left join lateral (
        select coalesce(public.fn_commissions_loss_kind(d.policy_status_standard),
                        public.fn_commissions_loss_kind(d.status),
                        public.fn_commissions_loss_kind(d.chargeback_status)) as loss_kind,
               (coalesce(d.chargeback_at, d.status_updated_at) at time zone 'America/Phoenix')::date as loss_on,
               regexp_replace(lower(btrim(coalesce(d.policy_status_standard, ''))), '[^a-z]+', '_', 'g')
                 in ('active', 'in_force', 'issued_paid', 'paid') as paid,
               d.client_dob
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
               b.status_bucket in ('active', 'claim') as paid,
               b.product, b.insured_age, b.insured_age_on, coalesce(b.sold_on, b.effective_on) as sold_on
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
           round(coalesce(r.pct, 60) * f.band, 2) as rate,
           f.ap * coalesce(r.pct, 60) * f.band / 100.0 as full_amount,
           f.loss_kind is not null as lost, coalesce(f.loss_on, f.d) as lost_on, f.paid_out
      from flagged f
      left join rates r on r.canon = f.seller
     where f.seller is not null
       and f.origin <> 'external_daily_gap'
       and (p_earners is null or f.seller = any(p_earners))
    union all
    select h.root, 'override'::text, f.d, f.seller, h.first_hop, f.row_key, f.origin, null::text, f.carrier, f.ap,
           round(greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0) * f.band, 2),
           f.ap * greatest(coalesce(rr.pct, 60) - coalesce(rh.pct, 60), 0) * f.band / 100.0,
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
