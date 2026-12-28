-- Galaxy Dialer lead card: add what a past recorded conversation with this number told us
-- (Sam, 2026-12-10: "any information derived from transcripts from any client being recalled should be pre-populated
-- on the screen"). Facts come from readymode_call_insights (summary, carrier approval, mortgage protection, spouse,
-- price / bank / SSN pushback, other openings), newest conversation first. Everything else is unchanged.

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
  )
  select jsonb_build_object(
    'phone10', ok.phone10,
    'lead', (select to_jsonb(lead) from lead),
    'history', (select to_jsonb(hist) from hist),
    'galaxy', (select to_jsonb(ours) from ours),
    'insight', (select to_jsonb(known) from known))
  from ok
$function$;
revoke all on function public.galaxy_my_dialer_lead_card() from public, anon;
grant execute on function public.galaxy_my_dialer_lead_card() to authenticated;
comment on function public.galaxy_my_dialer_lead_card() is 'MP-311 Galaxy call screen: lead file and call history for the number the caller is on the line with. Null when they are not on a call.';
