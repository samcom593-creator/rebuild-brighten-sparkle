-- Chargeback transactions, observed debt balances and recovery receipts are
-- distinct operands. A missing or stale debt balance cannot confirm current debt.
create or replace function public.commissions_dashboard(p_agent_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '20s'
as $function$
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

  select max(f.pct), (array_agg(f.provenance order by f.pct desc nulls last))[1]
    into v_rate, v_prov
    from unnest(v_ids) u(id)
    cross join lateral public.fn_agent_contract_pct(u.id) f
   where f.pct is not null and coalesce(f.provenance, 'unknown') <> 'unknown';
  v_rate_on_file := v_rate is not null;
  if not v_rate_on_file then
    select (array_agg(f.provenance))[1] into v_prov from public.fn_agent_contract_pct(v_agent) f;
  end if;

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
  ), matched as (
    select t.row_key, t.posted_date, t.client_name, t.carrier, t.product, t.policy_number,
           t.annual_premium, t.status as deal_status, t.origin,
           case when v_rate_on_file then t.direct_estimate end as est,
           f.carrier as feed_carrier, f.feed_state, f.last_read_on,
           k.policy_key, p.policy_key is not null as portal_has_policy,
           coalesce(n.npn is not null
             and (p.agent_id is null or p.agent_id = any(v_ids))
             and (t.agent_id is null or t.agent_id = any(v_ids))
             and (t.raw_agent_id is null or t.raw_agent_id = any(v_ids)), false) as identity_verified,
           p.carrier as book_carrier, p.status_bucket, p.status_raw, p.status_changed_on,
           p.issued_on, p.lost_on, p.close_reason, p.last_seen_on
      from public.v_production_comp_truth t
      cross join lateral (select public.fn_carrier_pn_key(t.policy_number) as policy_key) k
      left join feeds f on lower(f.source_carrier) =
        case lower(btrim(t.carrier)) when 'combined' then 'chubb' else lower(btrim(t.carrier)) end
      left join public.carrier_book_policies p on p.carrier = f.source_carrier and p.policy_key = k.policy_key
      left join verified_npns n on n.npn = nullif(regexp_replace(coalesce(p.agent_npn, ''), '[^0-9]', '', 'g'), '')
     where (t.agent_id = any (v_ids) or t.raw_agent_id = any (v_ids))
       and t.origin is distinct from 'external_daily_gap'
       and t.posted_date >= v_today - 400
  ), assessed as (
    select m.*,
           case
             when m.feed_carrier is null then null
             when m.feed_state = 'failed' then 'feed_failed'
             when m.feed_state = 'unknown' then 'feed_unknown'
             when m.feed_state = 'stale' then 'feed_stale'
             when m.policy_key is null then 'missing_policy'
             when m.portal_has_policy and not m.identity_verified then 'identity_unverified'
             when m.portal_has_policy and m.last_seen_on < m.last_read_on then 'policy_not_observed'
             when m.portal_has_policy and coalesce(m.status_bucket, '') not in (
               'active', 'claim', 'pending', 'started', 'at_risk', 'lapsed', 'not_taken', 'abandoned',
               'declined', 'withdrawn', 'cancelled'
             ) then 'status_unknown'
           end as unresolved_reason
      from matched m
  ), rows as materialized (
    select a.row_key, a.posted_date, a.client_name, a.carrier, a.product, a.policy_number,
           a.annual_premium, a.deal_status, a.origin, a.est, a.feed_carrier, a.last_read_on, a.unresolved_reason,
           case when a.unresolved_reason is null and a.identity_verified then a.book_carrier end as book_carrier,
           case when a.unresolved_reason is null and a.identity_verified then a.status_bucket end as status_bucket,
           case when a.unresolved_reason is null and a.identity_verified then a.status_raw end as status_raw,
           case when a.unresolved_reason is null and a.identity_verified then a.status_changed_on end as status_changed_on,
           case when a.unresolved_reason is null and a.identity_verified then a.issued_on end as issued_on,
           case when a.unresolved_reason is null and a.identity_verified then a.lost_on end as lost_on,
           case when a.unresolved_reason is null and a.identity_verified then a.close_reason end as close_reason
      from assessed a
  ), laned as (
    select r.*,
           case
             when r.status_bucket in ('active', 'claim') then 'in_force'
             when r.status_bucket in ('pending', 'started', 'at_risk') then 'pending'
             when r.status_bucket in ('lapsed', 'not_taken', 'abandoned', 'declined', 'withdrawn', 'cancelled') then 'lost'
             when lower(coalesce(r.deal_status, '')) in ('lapsed', 'cancelled', 'chargeback', 'charged_back', 'withdrawn', 'declined', 'not_taken') then 'lost'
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
        'deals_12m', count(*),
        'ap_12m', coalesce(sum(annual_premium), 0),
        'est_12m', sum(est),
        'lanes', jsonb_build_object(
          'in_force', jsonb_build_object('n', count(*) filter (where lane = 'in_force'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'in_force'), 0), 'est', sum(est) filter (where lane = 'in_force')),
          'pending', jsonb_build_object('n', count(*) filter (where lane = 'pending'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'pending'), 0), 'est', sum(est) filter (where lane = 'pending')),
          'awaiting_feed', jsonb_build_object('n', count(*) filter (where lane = 'awaiting_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'awaiting_feed'), 0), 'est', sum(est) filter (where lane = 'awaiting_feed')),
          'unresolved', jsonb_build_object('n', count(*) filter (where lane = 'unresolved'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'unresolved'), 0), 'est', sum(est) filter (where lane = 'unresolved')),
          'lost', jsonb_build_object('n', count(*) filter (where lane = 'lost'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'lost'), 0), 'est', sum(est) filter (where lane = 'lost')),
          'not_in_feed', jsonb_build_object('n', count(*) filter (where lane = 'not_in_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'not_in_feed'), 0), 'est', sum(est) filter (where lane = 'not_in_feed')),
          'no_feed', jsonb_build_object('n', count(*) filter (where lane = 'no_feed'), 'ap', coalesce(sum(annual_premium) filter (where lane = 'no_feed'), 0), 'est', sum(est) filter (where lane = 'no_feed'))))
      from year),
    'months', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'month', to_char(m.m, 'YYYY-MM'),
               'deals', coalesce(x.deals, 0), 'ap', coalesce(x.ap, 0), 'est', x.est,
               'est_in_force', x.est_in_force, 'est_pending', x.est_pending, 'est_lost', x.est_lost, 'est_unknown', x.est_unknown)
             order by m.m), '[]'::jsonb)
        from generate_series(date_trunc('month', v_today)::date - interval '11 months', date_trunc('month', v_today)::date, interval '1 month') m(m)
        left join (
          select date_trunc('month', posted_date)::date as mm, count(*) as deals, sum(annual_premium) as ap, sum(est) as est,
                 sum(est) filter (where lane = 'in_force') as est_in_force,
                 sum(est) filter (where lane = 'pending') as est_pending,
                 sum(est) filter (where lane = 'lost') as est_lost,
                 sum(est) filter (where lane in ('awaiting_feed', 'unresolved', 'not_in_feed', 'no_feed')) as est_unknown
            from laned group by 1
        ) x on x.mm = m.m::date),
    'deals', (
      select coalesce(jsonb_agg(to_jsonb(d) order by d.posted_date desc nulls last, d.row_key), '[]'::jsonb)
        from (
          select row_key, posted_date, client_name, carrier, product, policy_number, annual_premium, est, deal_status, origin, lane,
                 book_carrier, status_bucket, status_raw, status_changed_on, issued_on, lost_on, close_reason, unresolved_reason
            from laned
           order by posted_date desc nulls last, row_key
           limit 500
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
revoke all on function public.commissions_dashboard(uuid) from public, anon;
grant execute on function public.commissions_dashboard(uuid) to authenticated;
