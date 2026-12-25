-- Search a lead by phone and open their lead card (Sam 12-23: Aisha's lead called her
-- back and she could not see who it was). galaxy_my_dialer_lead_card only knows the
-- caller's live dialer call, so a callback on any other line showed nothing.
--
-- galaxy_lead_card_for_phone10: the same card (file facts, past results, what was said),
-- built for one number. Private: only the lookup below may call it.
-- galaxy_lead_card_lookup: opens the card only when the caller had this lead before
-- (their own dialer calls, an assigned lead, their pipeline client or their own deal).
-- The owner opens any number. A number the caller never had answers exactly like a
-- number nobody has, so the search cannot be used to probe the lead book.
-- Read only. No lead, call, note or campaign is changed.

create or replace function public.galaxy_lead_card_for_phone10(p_phone10 text)
returns jsonb
language sql
stable security definer
set search_path to ''
as $function$
  with ok as (select p_phone10 as phone10 where p_phone10 ~ '^[0-9]{10}$'),
  lead as (
    select r.address, r.city, r.state, r.zip, r.age, r.email, r.attrs ->> 'Date Of Birth' as date_of_birth,
           r.campaign as lead_type, r.first_seen_at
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
  known as (
    select c.call_started_at as at, i.summary, i.approval_status, i.mortgage_protection, i.spouse_coverage,
           i.price_objection, i.bank_objection, i.ssn_objection, i.other_opportunities
    from public.readymode_dialer_calls c
    join public.readymode_call_insights i on i.call_id = c.id, ok
    where c.lead_phone10 = ok.phone10
    order by c.call_started_at desc nulls last
    limit 1
  ),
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
revoke all on function public.galaxy_lead_card_for_phone10(text) from public, anon, authenticated;

create or replace function public.galaxy_lead_card_lookup(p_phone text)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_phone text := public.consumer_phone10(p_phone);
  v_owner boolean;
  v_had boolean;
  v_name text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if v_phone is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_phone');
  end if;
  v_owner := public.is_owner();

  with mine as (
    select a.id from public.agents a where a.user_id = v_uid
    union select a.canonical_agent_id from public.agents a where a.user_id = v_uid and a.canonical_agent_id is not null
    union select al.id from public.agents al join public.agents a on a.user_id = v_uid
      where al.canonical_agent_id = coalesce(a.canonical_agent_id, a.id)
  ), seats as (
    select l.dialer_user from public.dialer_agent_logins l where l.user_id = v_uid and l.dialer_user is not null
  )
  select v_owner
      or exists (select 1 from public.readymode_dialer_calls c where c.lead_phone10 = v_phone and c.agent_id in (select id from mine))
      or exists (select 1 from public.dialer_call_log g
                 where right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) = v_phone
                   and g.dialer_user in (select dialer_user from seats))
      or exists (select 1 from public.client_leads cl where cl.phone_digits = v_phone and cl.assigned_agent_id in (select id from mine))
      or exists (select 1 from public.agentlink_clients ac where ac.agent_id in (select id from mine) and public.consumer_phone10(ac.phone) = v_phone)
      or exists (select 1 from public.deals d where d.agent_id in (select id from mine) and public.consumer_phone10(d.client_phone) = v_phone)
    into v_had;

  if not coalesce(v_had, false) then
    return jsonb_build_object('ok', false, 'reason', 'none');
  end if;

  select nullif(btrim(concat_ws(' ', n.first_name, n.last_name)), '') into v_name
  from (
    select r.first_name, r.last_name, 1 as rank, r.pulled_at as at from public.readymode_leads r where r.phone10 = v_phone
    union all select cl.first_name, cl.last_name, 2, cl.updated_at from public.client_leads cl where cl.phone_digits = v_phone
    union all select c.lead_first_name, c.lead_last_name, 3, c.call_started_at from public.readymode_dialer_calls c where c.lead_phone10 = v_phone
    union all select g.first_name, g.last_name, 4, g.created_at from public.dialer_call_log g
      where right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) = v_phone
  ) n
  where nullif(btrim(concat_ws(' ', n.first_name, n.last_name)), '') is not null
  order by n.rank, n.at desc nulls last
  limit 1;

  return jsonb_build_object('ok', true, 'phone10', v_phone, 'name', v_name,
    'card', public.galaxy_lead_card_for_phone10(v_phone));
end
$function$;
revoke all on function public.galaxy_lead_card_lookup(text) from public, anon;
grant execute on function public.galaxy_lead_card_lookup(text) to authenticated;
