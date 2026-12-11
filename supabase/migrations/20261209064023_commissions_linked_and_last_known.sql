-- Commissions tab agrees with the Policy book (Sam, 2026-12-08: "some of the finance numbers don't make sense").
-- One agent's Commissions tab read "Carrier status unclear 37, in force 0" beside a Policy book showing 21 in
-- force. Two rules caused it, and both are narrowed here, not removed:
--
-- 1. Identity. A carrier verdict still needs the same carrier and the same normalized policy number. It used to
--    need the carrier record's NPN to be the agent's own as well, which shuts out every sale written under an
--    upline's code. It now also accepts the carrier record that the reconcile linked (site_deal_id) to a live deal
--    this agent posted: one carrier policy links to at most one deal, so two agents who post the same number
--    cannot both receive the verdict. This is the same membership agent_carrier_book uses for the Policy book.
-- 2. Freshness. A failed or stale carrier read used to blank every status for that carrier. It now blanks only
--    the deals the carrier has no record of; a policy seen in the last successful read keeps the status from
--    that read, and the page prints the read date beside it. A policy missing from the last successful read is
--    still unresolved (policy_not_observed), and a deal with no number says so before it blames the feed.
--
-- Everything else is the live definition, unchanged.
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
  ), net as materialized (
    select t.row_key, t.posted_date, t.client_name, t.carrier, t.product, t.policy_number, t.annual_premium,
           t.status, t.origin, t.agent_id, t.raw_agent_id,
           case when v_rate_on_file then t.direct_estimate end as est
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
