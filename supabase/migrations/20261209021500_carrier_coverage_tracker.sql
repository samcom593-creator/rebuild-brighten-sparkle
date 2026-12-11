-- Carrier coverage tracker (Sam, 2026-12-08).
--
-- "Jontay's policy tab still shows no carrier policies on file. Make a system to track that."
--
-- Why his tab was empty: the policy tab listed only carrier rows written under the agent's own
-- writing code. Jontay has no code in the Ethos or Combined downline; his sales are written under
-- other agents' codes, so every one of his rows belonged to someone else's tab.
--
-- 1. carrier_coverage_rows(): every posted site deal, classified against the carrier book:
--      on_file     carrier row under the seller's own code
--      other_code  carrier row linked to this deal, written under another agent's code
--      missing     Ethos / Combined deal with no carrier row under any code we can read, with a reason:
--                  same_sale_other_post, number_mistyped, match_other_code, no_policy_number, too_new,
--                  other_book (writes through Ayro), no_writing_code, not_listed
--      no_feed     a carrier we have no feed for
-- 2. owner_carrier_coverage(): the owner view of that list (admin only), with a daily trend.
-- 3. carrier_coverage_daily + carrier_coverage_snapshot(): one row a day, written by pg_cron.
-- 4. agent_carrier_book(): the policy tab now also shows carrier rows linked to deals the agent
--    posted, labelled with whose code they were written under, and reports how many of the agent's
--    recent posts the carrier does not list.
-- 5. production_policy_cohort(): the issued / paid / placement card accepts an exact policy-number
--    link when the policy was written under another agent's code. It used to require the same writer,
--    which left those sales permanently "unmatched".
--
-- Additive. No production, commission or leaderboard figure changes.

create or replace function public.carrier_coverage_rows(p_days integer default 60, p_agent uuid default null)
returns table (
  deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text,
  posted_on date, annual_premium numeric, state text, reason text, written_under text,
  other_poster text, carrier_number text, bucket text
)
language sql
stable security definer
set search_path to ''
as $function$
  with today as (select (now() at time zone 'America/Phoenix')::date as d),
  native as (
    select d.id, coalesce(a.canonical_agent_id, a.id) as agent_id,
           coalesce(ca.display_name, a.display_name) as agent_name,
           nullif(btrim(coalesce(d.client_first_name, '') || ' ' || coalesce(d.client_last_name, '')), '') as client,
           d.client_first_name, c.name as carrier, d.policy_number, d.annual_premium,
           (d.posted_at at time zone 'America/Phoenix')::date as posted_on
      from public.deals d
      join public.agents a on a.id = d.agent_id
      left join public.agents ca on ca.id = a.canonical_agent_id
      left join public.carriers c on c.id = d.carrier_id
     where d.source::text = 'apex_native' and d.posted_at is not null and d.posted_at <= now()
       and lower(coalesce(d.status, '')) not in ('draft', 'duplicate')
       and (d.posted_at at time zone 'America/Phoenix')::date
             >= (select t.d from today t) - greatest(1, least(coalesce(p_days, 60), 400))
       and (p_agent is null or coalesce(a.canonical_agent_id, a.id) = p_agent)
  ), linked as (
    select n.*, l.book_carrier is not null as is_linked, l.book_number, l.status_bucket, l.writer_id, l.writer_name
      from native n
      left join lateral (
        select p.carrier as book_carrier, p.policy_number as book_number, p.status_bucket,
               coalesce(w.canonical_agent_id, w.id) as writer_id,
               coalesce(wc.display_name, w.display_name, p.agent_name) as writer_name
          from public.carrier_book_policies p
          left join public.agents w on w.id = p.agent_id
          left join public.agents wc on wc.id = w.canonical_agent_id
         where p.site_deal_id = n.id
         order by (coalesce(w.canonical_agent_id, w.id) = n.agent_id) desc nulls last, p.last_seen_on desc nulls last
         limit 1
      ) l on true
  ), hinted as (
    -- A deal the carrier does not list under its typed number may still be there under another
    -- number: same premium to the dollar, same week, same first name.
    select k.*, h.hint_number, h.hint_writer, h.hint_writer_id, h.other_poster,
           exists (select 1 from public.carrier_book_policies p join public.agents w on w.id = p.agent_id
                    where coalesce(w.canonical_agent_id, w.id) = k.agent_id) as has_code,
           exists (select 1 from public.ayro_book b join public.agents ba on ba.id = b.agent_id
                    where coalesce(ba.canonical_agent_id, ba.id) = k.agent_id) as in_ayro
      from linked k
      left join lateral (
        select p.policy_number as hint_number, coalesce(w.display_name, p.agent_name) as hint_writer,
               coalesce(w.canonical_agent_id, w.id) as hint_writer_id,
               (select coalesce(oa.display_name, 'another agent')
                  from public.deals od join public.agents oa on oa.id = od.agent_id
                 where od.id = p.site_deal_id) as other_poster
          from public.carrier_book_policies p
          left join public.agents w on w.id = p.agent_id
         where not k.is_linked
           and k.annual_premium is not null and p.annual_premium is not null
           and abs(p.annual_premium - k.annual_premium) <= 1
           and abs(coalesce(p.sold_on, p.effective_on) - k.posted_on) <= 10
           and length(btrim(coalesce(k.client_first_name, ''))) >= 3
           and left(lower(btrim(p.client_name)), 3) = left(lower(btrim(k.client_first_name)), 3)
           and p.site_deal_id is distinct from k.id
         order by abs(coalesce(p.sold_on, p.effective_on) - k.posted_on), p.policy_number
         limit 1
      ) h on true
  )
  select h.id, h.agent_id, h.agent_name, h.client, h.carrier, h.policy_number, h.posted_on, h.annual_premium,
    case when h.is_linked and h.writer_id = h.agent_id then 'on_file'
         when h.is_linked then 'other_code'
         when lower(coalesce(h.carrier, '')) !~ '(ethos|combined|chubb)' then 'no_feed'
         else 'missing' end as state,
    case when h.is_linked then null
         when lower(coalesce(h.carrier, '')) !~ '(ethos|combined|chubb)' then 'no_feed'
         when h.hint_number is not null and h.other_poster is not null then 'same_sale_other_post'
         when h.hint_number is not null and h.hint_writer_id = h.agent_id then 'number_mistyped'
         when h.hint_number is not null then 'match_other_code'
         when public.fn_policy_number_grade(h.policy_number) <> 'ok' then 'no_policy_number'
         -- An agent with no code of their own in the carrier book will not show up on the next read,
         -- so "too new" would be the wrong answer for them.
         when not h.has_code and h.in_ayro then 'other_book'
         when not h.has_code then 'no_writing_code'
         when h.posted_on >= (select t.d from today t) - 2 then 'too_new'
         when h.in_ayro then 'other_book'
         else 'not_listed' end as reason,
    case when h.is_linked and h.writer_id is distinct from h.agent_id then h.writer_name
         when not h.is_linked then h.hint_writer end as written_under,
    case when not h.is_linked then h.other_poster end as other_poster,
    case when h.is_linked then h.book_number else h.hint_number end as carrier_number,
    h.status_bucket
  from hinted h
$function$;

create table if not exists public.carrier_coverage_daily (
  snapshot_on date primary key,
  window_days integer not null,
  posted integer not null,
  on_file integer not null,
  other_code integer not null,
  missing integer not null,
  missing_ap numeric not null,
  no_feed integer not null,
  counted_twice integer not null,
  counted_twice_ap numeric not null,
  agents jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.carrier_coverage_daily enable row level security;
revoke all on public.carrier_coverage_daily from public, anon, authenticated;
grant select on public.carrier_coverage_daily to authenticated;
drop policy if exists "Admins read carrier coverage history" on public.carrier_coverage_daily;
create policy "Admins read carrier coverage history" on public.carrier_coverage_daily
  for select to authenticated using (public.has_role((select auth.uid()), 'admin'::public.app_role));

-- Site deals that production also counts a second time from an outside book (same policy number).
create or replace function public.carrier_coverage_counted_twice()
returns table (agent_id uuid, agent_name text, site_agent text, policy_number text, origin text,
               extra_ap numeric, site_ap numeric, posted_on date)
language sql
stable security definer
set search_path to ''
as $function$
  select e.agent_id, e.agent_name, n.agent_name, e.policy_number, e.origin,
         e.annual_premium, n.annual_premium, e.posted_date
    from public.mv_production_comp_truth e
    join public.mv_production_comp_truth n
      on public.fn_carrier_pn_key(n.policy_number) = public.fn_carrier_pn_key(e.policy_number)
     and n.origin = 'apex_native' and e.origin <> 'apex_native'
   where length(coalesce(public.fn_carrier_pn_key(e.policy_number), '')) >= 5
$function$;

create or replace function public.carrier_coverage_snapshot()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_day date := (now() at time zone 'America/Phoenix')::date;
  v_row public.carrier_coverage_daily;
begin
  with r as materialized (select * from public.carrier_coverage_rows(60, null)),
  dup as (select count(*) as n, coalesce(sum(extra_ap), 0) as ap from public.carrier_coverage_counted_twice())
  insert into public.carrier_coverage_daily as t
    (snapshot_on, window_days, posted, on_file, other_code, missing, missing_ap, no_feed,
     counted_twice, counted_twice_ap, agents)
  select v_day, 60, count(*), count(*) filter (where state = 'on_file'),
         count(*) filter (where state = 'other_code'), count(*) filter (where state = 'missing'),
         coalesce(sum(annual_premium) filter (where state = 'missing'), 0),
         count(*) filter (where state = 'no_feed'),
         (select n from dup), (select ap from dup),
         coalesce((select jsonb_agg(jsonb_build_object('agent_id', a.agent_id, 'name', a.name,
                     'missing', a.missing, 'missing_ap', a.missing_ap, 'other_code', a.other_code) order by a.missing_ap desc)
                     from (select x.agent_id, max(x.agent_name) as name,
                                  count(*) filter (where x.state = 'missing') as missing,
                                  coalesce(sum(x.annual_premium) filter (where x.state = 'missing'), 0) as missing_ap,
                                  count(*) filter (where x.state = 'other_code') as other_code
                             from r x group by x.agent_id
                           having count(*) filter (where x.state in ('missing', 'other_code')) > 0) a), '[]'::jsonb)
    from r
  on conflict (snapshot_on) do update set
    window_days = excluded.window_days, posted = excluded.posted, on_file = excluded.on_file,
    other_code = excluded.other_code, missing = excluded.missing, missing_ap = excluded.missing_ap,
    no_feed = excluded.no_feed, counted_twice = excluded.counted_twice,
    counted_twice_ap = excluded.counted_twice_ap, agents = excluded.agents, updated_at = now()
  returning t.* into v_row;
  return jsonb_build_object('snapshot_on', v_row.snapshot_on, 'missing', v_row.missing, 'other_code', v_row.other_code);
end
$function$;

create or replace function public.owner_carrier_coverage(p_days integer default 60)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_days integer := greatest(7, least(coalesce(p_days, 60), 365));
  v jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  with r as materialized (select * from public.carrier_coverage_rows(v_days, null)),
  per_agent as (
    select r.agent_id, max(r.agent_name) as name,
      count(*) as posted,
      count(*) filter (where r.state = 'on_file') as on_file,
      count(*) filter (where r.state = 'other_code') as other_code,
      count(*) filter (where r.state = 'missing') as missing,
      coalesce(sum(r.annual_premium) filter (where r.state = 'missing'), 0) as missing_ap,
      count(*) filter (where r.state = 'no_feed') as no_feed,
      max(r.posted_on) as last_posted_on,
      string_agg(distinct r.written_under, ', ') filter (where r.state = 'other_code') as other_code_names,
      mode() within group (order by r.reason) filter (where r.state = 'missing') as top_reason
    from r group by r.agent_id
  ), flagged as (
    select pa.*,
      not exists (select 1 from public.carrier_book_policies p join public.agents w on w.id = p.agent_id
                   where coalesce(w.canonical_agent_id, w.id) = pa.agent_id
                     and p.status_bucket not in ('quote', 'started'))
      and not exists (select 1 from public.carrier_book_policies p
                        join public.deals d on d.id = p.site_deal_id
                        join public.agents da on da.id = d.agent_id
                       where coalesce(da.canonical_agent_id, da.id) = pa.agent_id
                         and p.status_bucket not in ('quote', 'started')) as tab_empty
    from per_agent pa
  ), dup as materialized (select * from public.carrier_coverage_counted_twice())
  select jsonb_build_object(
    'as_of', now(), 'window_days', v_days,
    'sources', (select coalesce(jsonb_agg(jsonb_build_object(
                  'carrier', case when f.carrier = 'Chubb' then 'Combined' else f.carrier end,
                  'last_ok_at', f.last_ok_at, 'hours_stale', round(f.hours_stale::numeric, 1)) order by f.carrier), '[]'::jsonb)
                  from public.v_carrier_book_freshness f),
    'ayro_last_read', (select max(b.imported_at) from public.ayro_book b),
    'totals', (select jsonb_build_object(
                  'posted', count(*), 'on_file', count(*) filter (where state = 'on_file'),
                  'other_code', count(*) filter (where state = 'other_code'),
                  'missing', count(*) filter (where state = 'missing'),
                  'missing_ap', coalesce(sum(annual_premium) filter (where state = 'missing'), 0),
                  'no_feed', count(*) filter (where state = 'no_feed'),
                  'agents_missing', (select count(*) from flagged where missing > 0),
                  'agents_empty_tab', (select count(*) from flagged where tab_empty and posted > no_feed)) from r),
    'agents', (select coalesce(jsonb_agg(jsonb_build_object(
                  'agent_id', f.agent_id, 'name', f.name, 'posted', f.posted, 'on_file', f.on_file,
                  'other_code', f.other_code, 'other_code_names', f.other_code_names,
                  'missing', f.missing, 'missing_ap', f.missing_ap, 'no_feed', f.no_feed,
                  'top_reason', f.top_reason, 'last_posted_on', f.last_posted_on, 'tab_empty', f.tab_empty)
                  order by f.missing_ap desc, f.other_code desc, f.name), '[]'::jsonb)
                 from flagged f where f.missing > 0 or f.other_code > 0),
    'deals', (select coalesce(jsonb_agg(to_jsonb(x) order by x.posted_on desc, x.annual_premium desc nulls last), '[]'::jsonb)
                from (select r.deal_id, r.agent_id, r.agent_name as agent, r.client, r.carrier, r.policy_number,
                             r.posted_on, r.annual_premium, r.reason, r.written_under, r.other_poster, r.carrier_number
                        from r where r.state = 'missing'
                       order by r.posted_on desc, r.annual_premium desc nulls last limit 300) x),
    'counted_twice', jsonb_build_object(
        'count', (select count(*) from dup), 'annual_premium', (select coalesce(sum(extra_ap), 0) from dup),
        'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                    'agent', d.site_agent, 'policy_number', d.policy_number, 'source', d.origin,
                    'extra_ap', d.extra_ap, 'site_ap', d.site_ap, 'posted_on', d.posted_on)
                    order by d.posted_on desc), '[]'::jsonb) from dup d)),
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('day', t.snapshot_on, 'missing', t.missing,
                 'missing_ap', t.missing_ap, 'other_code', t.other_code, 'counted_twice', t.counted_twice)
                 order by t.snapshot_on), '[]'::jsonb)
                from (select * from public.carrier_coverage_daily order by snapshot_on desc limit 30) t)
  ) into v;
  return v;
end
$function$;

CREATE OR REPLACE FUNCTION public.agent_carrier_book(p_agent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_canon uuid; v_ids uuid[]; v jsonb; v_npns text[]; v_gap jsonb;
  v_today date := (now() at time zone 'America/Phoenix')::date;
begin
  if p_agent_id is null or not public.apex_can_read_agent(p_agent_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select coalesce(canonical_agent_id, id) into v_canon from public.agents where id = p_agent_id;
  select array_agg(id) into v_ids from public.agents where id = v_canon or canonical_agent_id = v_canon;
  select array_agg(distinct agent_npn) into v_npns from public.carrier_book_policies where agent_id = any(v_ids) and agent_npn is not null;

  select jsonb_build_object('count', count(*), 'annual_premium', coalesce(sum(annual_premium), 0)) into v_gap
    from public.carrier_coverage_rows(60, v_canon) where state = 'missing';

  with p as (select cp.* from public.carrier_book_policies cp
              where cp.agent_id = any(v_ids)
                 or cp.site_deal_id in (select d.id from public.deals d
                                         where d.agent_id = any(v_ids)
                                           and lower(coalesce(d.status,'')) not in ('draft','duplicate'))),
       cb as (select * from public.carrier_book_chargebacks where agent_id = any(v_ids) and source = 'comp_ledger'),
       debt as (select * from public.carrier_book_chargebacks where agent_id = any(v_ids) and source = 'debt_outstanding')
  select jsonb_build_object(
    'agent_id', v_canon, 'requested_agent_id', p_agent_id,
    'as_of', (select max(run_at) from public.carrier_book_runs where ok),
    'summary', jsonb_build_object(
      'written', (select count(*) from p where public.fn_carrier_bucket_written(status_bucket)),
      'written_ap', (select coalesce(sum(annual_premium),0) from p where public.fn_carrier_bucket_written(status_bucket)),
      'written_30d', (select count(*) from p where public.fn_carrier_bucket_written(status_bucket) and sold_on >= v_today - 30),
      'written_30d_ap', (select coalesce(sum(annual_premium),0) from p where public.fn_carrier_bucket_written(status_bucket) and sold_on >= v_today - 30),
      'submitted', (select count(*) from p where status_bucket = 'pending'),
      'in_force', (select count(*) from p where status_bucket in ('active','claim')),
      'in_force_ap', (select coalesce(sum(annual_premium),0) from p where status_bucket in ('active','claim')),
      'at_risk', (select count(*) from p where status_bucket = 'at_risk'),
      'lapsed', (select count(*) from p where status_bucket = 'lapsed'),
      'not_placed', (select count(*) from p where status_bucket in ('not_taken','declined','abandoned')),
      'retention_pct', (select case when count(*) filter (where public.fn_carrier_bucket_placed(status_bucket)) > 0
                         then round(100.0 * count(*) filter (where status_bucket in ('active','claim'))
                                  / count(*) filter (where public.fn_carrier_bucket_placed(status_bucket)), 1) end from p),
      'not_on_site', (select count(*) from p where site_match is null and public.fn_carrier_bucket_written(status_bucket)),
      'chargebacks', (select count(*) from cb),
      'chargeback_amount', (select coalesce(sum(amount),0) from cb),
      'debt_outstanding', (select coalesce(sum(amount),0) from debt)
    ),
    'by_carrier', (select coalesce(jsonb_agg(jsonb_build_object('carrier', c, 'written', w, 'in_force', i, 'lapsed', l)), '[]') from (
        select case when carrier='Chubb' then 'Combined' else carrier end c,
               count(*) filter (where public.fn_carrier_bucket_written(status_bucket)) w,
               count(*) filter (where status_bucket in ('active','claim')) i,
               count(*) filter (where status_bucket in ('lapsed','at_risk')) l
          from p group by 1) s),
    'ethos_portal', (select jsonb_build_object('issued_ap', e.issued_annual_premium, 'inforce_ap', e.inforce_issued_premium,
                       'persistency_m4', e.persistency_m4, 'persistency_m13', e.persistency_m13,
                       'outstanding_chargeback', e.outstanding_chargeback, 'advance_pay', e.on_advanced_pay)
                       from public.ethos_live_production e
                      where e.npn = any(v_npns) and e.snapshot_on = (select max(snapshot_on) from public.ethos_live_production)
                      limit 1),
    'posted_not_on_file', v_gap,
    'carrier_sources', (select coalesce(jsonb_agg(jsonb_build_object('carrier',s.carrier,'policy_count',s.policy_count,'last_seen_on',s.last_seen_on)),'[]'::jsonb) from (select case when carrier='Chubb' then 'Combined' else carrier end as carrier,count(*) as policy_count,min(last_seen_on) as last_seen_on from p group by 1) s), 'policies', (select coalesce(jsonb_agg(jsonb_build_object(
        'key', p.carrier || ':' || p.policy_key,
        'carrier', case when p.carrier='Chubb' then 'Combined' else p.carrier end,
        'underwriter', p.underwriter, 'policy_number', p.policy_number, 'client', p.client_name,
        'product', p.product, 'bucket', p.status_bucket, 'label', public.fn_carrier_status_label(p.status_bucket),
        'status_raw', p.status_raw, 'status_pre', p.status_pre, 'last_seen_on', p.last_seen_on, 'close_reason', p.close_reason,
        'annual_premium', p.annual_premium, 'face_amount', p.face_amount,
        'sold_on', p.sold_on, 'effective_on', p.effective_on, 'changed_on', p.status_changed_on,
        'on_site', p.site_match is not null,
        'written_under', case when p.agent_id is null or not (p.agent_id = any(v_ids))
                              then coalesce((select w.display_name from public.agents w where w.id = p.agent_id), p.agent_name) end,
        'sold_by', (select coalesce(sc.display_name, sa.display_name)
                      from public.deals sd join public.agents sa on sa.id = sd.agent_id
                      left join public.agents sc on sc.id = sa.canonical_agent_id
                     where sd.id = p.site_deal_id and p.agent_id = any(v_ids) and not (sd.agent_id = any(v_ids))),
        'chargeback', (select sum(c.amount) from public.carrier_book_chargebacks c
                        where c.source = 'comp_ledger' and c.carrier = p.carrier
                          and c.agent_id is not distinct from p.agent_id
                          and public.fn_carrier_pn_key(c.policy_number) = p.policy_key)
      ) order by coalesce(p.sold_on, p.effective_on) desc nulls last), '[]')
      from p where p.status_bucket not in ('quote','started'))
  ) into v;
  return v;
end $function$;

CREATE OR REPLACE FUNCTION public.production_policy_cohort(p_start date, p_end date, p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_admin boolean := public.apex_is_admin();
  v_personal uuid[] := '{}'; v_downline uuid[] := '{}'; v_target uuid; v_result jsonb;
begin
  if auth.uid() is null or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid()) then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end <= p_start or p_end > v_today + 1 or p_end-p_start > 3660 then
    raise exception 'Invalid Phoenix date window' using errcode = '22023';
  end if;
  if p_agent_id is not null then
    select coalesce(canonical_agent_id,id) into v_target from public.agents where id=p_agent_id;
    if v_target is null or not (exists(select 1 from public.agents a
      where coalesce(a.canonical_agent_id,a.id)=v_target and a.user_id=auth.uid())
      or public.production_can_read_agent(v_target)) then
      raise exception 'Producer not found or access denied' using errcode = '42501';
    end if;
    v_personal := array[v_target];
  else
    select coalesce(array_agg(distinct coalesce(canonical_agent_id,id)),'{}'::uuid[]) into v_personal
      from public.agents where user_id=auth.uid();
    select coalesce(array_agg(distinct h.member) filter (where not h.member=any(v_personal)),'{}'::uuid[]) into v_downline
      from public.fn_hierarchy_first_hops(v_personal) h;
  end if;

  with native_rows as materialized (
    select d.id,coalesce(a.canonical_agent_id,a.id) as agent_id,d.annual_premium,
      (d.posted_at at time zone 'America/Phoenix')::date as posted_date,
      d.posted_at, d.carrier_id, c.name as carrier
    from public.deals d
    join public.agents a on a.id=d.agent_id
    left join public.carriers c on c.id=d.carrier_id
    where d.source::text='apex_native' and d.posted_at is not null and d.posted_at <= now()
      and lower(coalesce(d.status,'')) not in ('draft','duplicate')
      and (d.posted_at at time zone 'America/Phoenix')::date <= v_today
      and (coalesce(a.canonical_agent_id,a.id)=any(v_personal || v_downline)
        or (p_agent_id is null and v_admin))
  ), cohort as materialized (
    select * from native_rows where posted_date >= p_start and posted_date < p_end
  ), matched as materialized (
    select d.*,m.matches,
      case when m.matches=1 then m.status_bucket end as source_bucket,
      case when m.matches=1 then m.pre_status end as pre_status,
      case when m.matches=1 then m.raw_status end as raw_status,
      case when m.matches=1 then m.carrier_premium end as carrier_premium,
      case when m.matches=1 then m.last_seen_on end as last_seen_on,
      case when m.matches=1 then m.carrier end as matched_carrier
      from cohort d
      left join lateral (
        select count(*) as matches,min(p.status_bucket) as status_bucket,min(p.status_raw) as raw_status,min(p.status_pre) as pre_status,
          min(p.annual_premium) as carrier_premium,min(p.last_seen_on) as last_seen_on,min(p.carrier) as carrier
          from public.carrier_book_policies p
          left join public.agents pa on pa.id=p.agent_id
         where p.site_deal_id=d.id
           and (coalesce(pa.canonical_agent_id,pa.id)=d.agent_id or p.site_match='policy_number')
           and (lower(p.carrier)=lower(d.carrier)
             or (p.carrier='Chubb' and lower(d.carrier) ~ '(combined|chubb)')
             or (p.carrier='Ethos' and lower(d.carrier) like '%ethos%'))
      ) m on true
  ), evidence as (
    select m.*,
      coalesce(nullif(public.fn_carrier_status_bucket(matched_carrier,raw_status,pre_status,null),'unknown'),source_bucket) as bucket,
      case when source_bucket in ('lapsed','declined','not_taken','abandoned')
        and ((public.fn_carrier_status_bucket(matched_carrier,raw_status,pre_status,null) not in ('unknown',source_bucket))
          or upper(coalesce(raw_status,'')) in ('PAID','ISSUED AND PAID','ISSUED_AND_PAID')) then true
        else false end as conflict,
      case when source_bucket='active' and ((matched_carrier='Ethos' and upper(btrim(raw_status))='PREMIUM_PAYING')
        or upper(btrim(raw_status)) in ('PAID','ISSUED AND PAID','ISSUED_AND_PAID')) then true else false end as paying
      from matched m
  ), supported as (
    select e.*,
      matches=1 and not conflict and bucket in ('pending','active','claim','at_risk','lapsed','declined','not_taken','abandoned') as status_known,
      matches=1 and not conflict and (paying
        or (bucket='pending' and upper(btrim(raw_status)) in ('PENDING_INITIAL_PREMIUM','ISSUED_NOT_PAID','ISSUED, NOT PAID'))
        or bucket in ('declined','not_taken','abandoned')) as payment_supported
      from evidence e
  ), scoped as (
    select 'personal'::text as scope,s.* from supported s where agent_id=any(v_personal)
    union all select 'downline',s.* from supported s where p_agent_id is null and agent_id=any(v_downline)
    union all select 'agency',s.* from supported s where p_agent_id is null and v_admin
  ), totals as (
    select scope,count(*) as posted_policies,
      case when count(*) filter (where annual_premium is null)=0 then coalesce(sum(annual_premium),0) end as posted_ap,
      count(*) filter (where matches=1) as matched_policies,
      count(*) filter (where matches=0) as unmatched_policies,
      count(*) filter (where matches>1) as ambiguous_policies,
      count(*) filter (where status_known) as status_known_policies,
      count(*) filter (where payment_supported) as payment_supported_policies,
      count(*) filter (where paying and not conflict) as paying_status_policies,
      case when count(*) filter (where matches=1)>0
        and count(*) filter (where paying and not conflict and carrier_premium is null)=0
        then coalesce(sum(carrier_premium) filter (where paying and not conflict),0) end as paying_status_ap,
      count(*) filter (where status_known and bucket in ('active','claim')) as in_force_policies,
      count(*) filter (where status_known and bucket='pending') as pending_policies,
      count(*) filter (where status_known and bucket in ('declined','not_taken','abandoned')) as not_placed_policies,
      count(*) filter (where status_known and bucket='at_risk') as at_risk_policies,
      count(*) filter (where status_known and bucket='lapsed') as lapsed_policies,
      count(*) filter (where conflict) as conflicting_policies,
      min(last_seen_on) as oldest_observed_on,max(last_seen_on) as newest_observed_on
      from scoped group by scope
  ), complete as (
    select seed.scope,coalesce(t.posted_policies,0) as posted_policies,
      case when t.scope is null then 0 else t.posted_ap end as posted_ap,
      coalesce(t.matched_policies,0) as matched_policies,coalesce(t.unmatched_policies,0) as unmatched_policies,
      coalesce(t.ambiguous_policies,0) as ambiguous_policies,coalesce(t.status_known_policies,0) as status_known_policies,
      coalesce(t.payment_supported_policies,0) as payment_supported_policies,coalesce(t.paying_status_policies,0) as paying_status_policies,
      t.paying_status_ap,coalesce(t.in_force_policies,0) as in_force_policies,coalesce(t.pending_policies,0) as pending_policies,
      coalesce(t.not_placed_policies,0) as not_placed_policies,coalesce(t.at_risk_policies,0) as at_risk_policies,
      coalesce(t.lapsed_policies,0) as lapsed_policies,coalesce(t.conflicting_policies,0) as conflicting_policies,
      t.oldest_observed_on,t.newest_observed_on
      from (values ('personal'),('downline'),('agency')) seed(scope)
      left join totals t using(scope)
      where seed.scope='personal' or (p_agent_id is null and (seed.scope='downline' or v_admin))
  )
  select jsonb_build_object('viewer_user_id',auth.uid(),'requested_agent_id',p_agent_id,'agent_id',v_target,
    'window',jsonb_build_object('start',p_start,'end_exclusive',p_end),'as_of',now(),'timezone','America/Phoenix',
    'scopes',(select jsonb_object_agg(scope,to_jsonb(c)-'scope') from complete c),
    'basis','Distinct native site deal IDs by posted Phoenix date, excluding persisted draft/duplicate statuses and future timestamps. Current carrier status requires one persisted site_deal_id and carrier link: either the same canonical writer, or an exact policy-number link when the policy was written under another agent''s code. Policy numbers never merge applications. Paying-status rate is unavailable unless every application has supported payment evidence. Status observations are not dated premium receipts.') into v_result;
  return v_result;
end $function$;

revoke all on function public.carrier_coverage_rows(integer, uuid) from public, anon, authenticated;
revoke all on function public.carrier_coverage_counted_twice() from public, anon, authenticated;
revoke all on function public.carrier_coverage_snapshot() from public, anon, authenticated;
revoke all on function public.owner_carrier_coverage(integer) from public, anon;
grant execute on function public.carrier_coverage_rows(integer, uuid) to service_role;
grant execute on function public.carrier_coverage_counted_twice() to service_role;
grant execute on function public.carrier_coverage_snapshot() to service_role;
grant execute on function public.owner_carrier_coverage(integer) to authenticated;

-- After the morning and evening carrier sweeps (06:20 and 21:20 Phoenix).
select cron.schedule('carrier-coverage-snapshot', '20 4,13 * * *',
  $job$set lock_timeout = '2s'; set statement_timeout = '60s'; select public.carrier_coverage_snapshot();$job$);

select public.carrier_coverage_snapshot();
