-- Galaxy Dialer lead card: a profile that builds with every conversation (Sam, 2026-12-11: "the more leads that they
-- talk to ... the more profile being built on their lead card. This is existing info, objections, beneficiary,
-- address, etc."). Until now the card showed the newest recorded call's facts only.
--
-- 1. readymode_call_insights.profile: the extra facts call-facts.py now reads from each transcript (coverage they
--    already have, beneficiary, address they gave, health, budget, best time to call, what they want covered, their
--    pushback in their own words). Null on rows read before this change; the Mac job fills those in.
-- 2. galaxy_my_dialer_lead_card() gains 'profile': every recorded conversation with the number on the line combined.
--    Each fact is the newest one said; the yes/no flags are true if any call said so; the last five call summaries.
--    'insight' (newest call only) stays as it was, so a page that has not refreshed keeps working.
-- Same gate as before: only the caller's own live call, nobody else's.

alter table public.readymode_call_insights add column if not exists profile jsonb;

create or replace function public.galaxy_my_dialer_lead_card()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with me as (
    select right(regexp_replace(coalesce(nullif(s.lead ->> 'phone_number', ''), s.lead ->> 'vendor_lead_code', ''), '\D', '', 'g'), 10) as phone10
    from public.dialer_agent_state s
    where s.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active)
      and s.status in ('incall', 'dead', 'dispo')
      and s.lead is not null
  ),
  ok as (select m.phone10 from me m where length(m.phone10) = 10),
  lead as (
    select r.address, r.city, r.state, r.zip, r.age, r.attrs ->> 'Date Of Birth' as date_of_birth, r.campaign as lead_type, r.first_seen_at
    from public.readymode_leads r, ok
    where r.phone10 = ok.phone10
    order by r.pulled_at desc nulls last
    limit 1
  ),
  hist as (
    select count(*)::int as calls,
           max(c.call_started_at) as last_at,
           (array_agg(c.disposition order by c.call_started_at desc nulls last) filter (where c.disposition is not null))[1] as last_result,
           max(c.call_started_at) filter (where c.disposition ilike 'do not call%') as dnc_at,
           max(c.call_started_at) filter (where c.disposition ilike 'completed sale%') as sold_at,
           coalesce(array_agg(distinct c.disposition) filter (where c.disposition ilike '%objection%'), '{}'::text[]) as objections
    from public.readymode_dialer_calls c, ok
    where c.lead_phone10 = ok.phone10
  ),
  ours as (
    select count(*)::int as calls,
           max(g.created_at) as last_at,
           (array_agg(g.status order by g.created_at desc) filter (where g.status is not null))[1] as last_result,
           max(g.created_at) filter (where g.status = 'DNC') as dnc_at,
           max(g.created_at) filter (where g.status = 'SALE') as sold_at
    from public.dialer_call_log g, ok
    where right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) = ok.phone10
  ),
  -- What the newest recorded conversation with this number told us (facts extracted from its transcript).
  known as (
    select c.call_started_at as at, i.summary, i.approval_status, i.mortgage_protection, i.spouse_coverage,
           i.price_objection, i.bank_objection, i.ssn_objection, i.other_opportunities
    from public.readymode_dialer_calls c
    join public.readymode_call_insights i on i.call_id = c.id, ok
    where c.lead_phone10 = ok.phone10
    order by c.call_started_at desc nulls last
    limit 1
  ),
  -- Every recorded conversation with this number.
  facts as (
    select c.call_started_at as at, i.summary, i.approval_status, i.mortgage_protection, i.spouse_coverage,
           i.price_objection, i.bank_objection, i.ssn_objection, i.other_opportunities, coalesce(i.profile, '{}'::jsonb) as p
    from public.readymode_dialer_calls c
    join public.readymode_call_insights i on i.call_id = c.id, ok
    where c.lead_phone10 = ok.phone10
  ),
  profile as (
    select
      count(*)::int as talks,
      max(f.at) as last_at,
      (array_agg(f.approval_status order by f.at desc nulls last) filter (where f.approval_status in ('approved', 'declined', 'pending')))[1] as approval_status,
      coalesce(bool_or(f.mortgage_protection), false) as mortgage_protection,
      coalesce(bool_or(f.spouse_coverage), false) as spouse_coverage,
      coalesce(bool_or(f.price_objection), false) as price_objection,
      coalesce(bool_or(f.bank_objection), false) as bank_objection,
      coalesce(bool_or(f.ssn_objection), false) as ssn_objection,
      (array_agg(f.p ->> 'existing_coverage' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'existing_coverage'), '') is not null))[1] as existing_coverage,
      (array_agg(f.p ->> 'beneficiary' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'beneficiary'), '') is not null))[1] as beneficiary,
      (array_agg(f.p ->> 'address' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'address'), '') is not null))[1] as address,
      (array_agg(f.p ->> 'age' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'age'), '') is not null))[1] as age,
      (array_agg(f.p ->> 'health' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'health'), '') is not null))[1] as health,
      (array_agg(f.p ->> 'budget' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'budget'), '') is not null))[1] as budget,
      (array_agg(f.p ->> 'best_time' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'best_time'), '') is not null))[1] as best_time,
      (array_agg(f.p ->> 'wants' order by f.at desc nulls last) filter (where nullif(btrim(f.p ->> 'wants'), '') is not null))[1] as wants,
      (select coalesce(array_agg(distinct o), '{}'::text[])
         from facts f2, unnest(coalesce(f2.other_opportunities, '{}'::text[])) o where nullif(btrim(o), '') is not null) as other_opportunities,
      (select coalesce(array_agg(distinct w), '{}'::text[])
         from facts f3, jsonb_array_elements_text(case when jsonb_typeof(f3.p -> 'pushback') = 'array' then f3.p -> 'pushback' else '[]'::jsonb end) w
         where nullif(btrim(w), '') is not null) as pushback,
      (select coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'text', x.summary) order by x.at desc nulls last), '[]'::jsonb)
         from (select f4.at, f4.summary from facts f4 where nullif(btrim(f4.summary), '') is not null
                 and f4.summary !~* '(no conversation|not reached|voicemail (greeting )?only)'
               order by f4.at desc nulls last limit 5) x) as notes
    from facts f
  )
  select jsonb_build_object(
    'phone10', ok.phone10,
    'lead', (select to_jsonb(lead) from lead),
    'history', (select to_jsonb(hist) from hist),
    'galaxy', (select to_jsonb(ours) from ours),
    'insight', (select to_jsonb(known) from known),
    'profile', (select case when p.talks > 0 then to_jsonb(p) end from profile p))
  from ok
$function$;
