-- Native per-record pass count includes no-answer and voicemail attempts that never
-- reach the web call log. Only the trusted queue reader writes this short-lived cache.
-- No names, numbers, transcripts, notes or credentials. Timestamps prevent stale reuse.
create table if not exists public.dialer_queue_attempts (
  list_id text not null, lead_id text not null, attempt integer not null check (attempt > 0),
  sampled_at timestamptz not null, valid_until timestamptz not null,
  primary key (list_id, lead_id), check (valid_until > sampled_at and valid_until <= sampled_at + interval '12 hours')
);
alter table public.dialer_queue_attempts enable row level security;
revoke all on public.dialer_queue_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.dialer_queue_attempts to service_role;

CREATE OR REPLACE FUNCTION public.galaxy_my_dialer_lead_card()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (
    select s.lead_id, s.lead ->> 'list_id' as list_id, s.lead ->> 'campaign' as campaign,
           s.call_started_at, s.dialer_user,
           right(regexp_replace(coalesce(nullif(s.lead ->> 'phone_number', ''), s.lead ->> 'vendor_lead_code', ''), '\D', '', 'g'), 10) as phone10
    from public.dialer_agent_state s
    where s.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active)
      and s.status in ('incall', 'dead', 'dispo')
      and s.lead is not null
  ),
  ok as (select m.* from me m where length(m.phone10) = 10),
  -- A queue is a source, never evidence of military service or an active policy.
  -- This compatibility row renders in the already-open owner's call screen.
  -- No changes to saved call notes, lead data, dispositions or campaign settings.
  owner_call as (
    select o.* from ok o
    where o.dialer_user = 'samtest' and (select auth.uid()) = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
      and o.campaign in ('GXHIVET','GXHIBEN','GXHIFEX')
  ),
  source as (
    select a.attempt, c.lead_type, c.lead_tier, c.age, c.has_beneficiary,
           lower(concat_ws(' ', c.military_status, c.veteran_status, r.military)) as military,
           r.campaign as file_type, o.campaign, o.phone10, o.call_started_at
    from owner_call o
    left join public.dialer_queue_attempts a on a.lead_id = o.lead_id and a.list_id = o.list_id
      and o.call_started_at >= a.sampled_at and o.call_started_at < a.valid_until
    left join public.client_leads c on c.phone_digits = o.phone10 and c.state = 'HI'
    left join lateral (
      select rl.attrs ->> 'Military_status' as military, rl.campaign
      from public.readymode_leads rl where rl.phone10=o.phone10 and rl.state='HI'
      order by rl.pulled_at desc nulls last limit 1
    ) r on true
  ),
  details as (
    select case
        when s.lead_type ilike '%benefici%' or s.lead_tier='A_PLUS_BENEFICIARY' then 'Beneficiary'
        when s.lead_type ilike '%whole life%' then 'Whole life'
        when s.lead_type ilike '%final expense%' then 'Final expense'
        when s.lead_type ilike '%policy%' then 'Policy lead · standing unconfirmed'
        when s.lead_type ilike '%veteran%' then 'Veterans list'
        when s.file_type ilike 'Veteran%' then 'Veterans list'
        when s.file_type ilike 'FEX%' then 'Final expense list'
        when s.file_type ilike 'Benefici%' then 'Beneficiary list'
        else 'Lead type unknown' end as kind,
      case s.lead_tier when 'A_PLUS_BENEFICIARY' then 'A+' when 'A List' then 'A'
        when 'B_LIST' then 'B' when 'C_LIST' then 'C' when 'D_LIST' then 'D' end as grade,
      case
        when s.military ~ '(widow|relative|spouse|dependent|family)' then 'Veteran family listed · own service unconfirmed'
        when s.military ~ '(non[- ]?vet|not a vet|never served|no service)' then 'File says non-veteran · unconfirmed'
        when s.military ~ 'honorable discharge' then 'File says honorable discharge · unconfirmed'
        when s.military ~ 'retired military' then 'File says retired military · unconfirmed'
        when s.military ~ 'active military' then 'File says active military · unconfirmed'
        when s.military ~ '(^| )veteran($| )' then 'File says veteran · unconfirmed'
        else 'Veteran status unknown' end as service,
      s.attempt, case when s.age between 18 and 115 then s.age end as age,
      s.has_beneficiary, s.campaign,
      (select max(g.created_at) from public.dialer_call_log g
        where right(regexp_replace(coalesce(g.phone,''), '\D', '', 'g'),10) = s.phone10
          and g.created_at < s.call_started_at and g.status is not null) as last_contact
    from source s
  ),
  context_line as (
    select d.*, concat_ws(' · ',d.kind, 'Grade ' || d.grade,
      case when d.attempt is not null then 'Galaxy attempt ' || d.attempt end,
      d.service, 'Age ' || d.age,
      case when d.has_beneficiary then 'Beneficiary on file' end,
      case when d.last_contact is not null then 'Prior Galaxy contact ' || to_char(d.last_contact at time zone 'Pacific/Honolulu','Mon DD') end) as display
    from details d
  ),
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
    'profile', (select case when x.display is not null then
        jsonb_set(to_jsonb(p), '{notes}', jsonb_build_array(jsonb_build_object('kind','lead_context','text',x.display)) || p.notes)
        when p.talks > 0 then to_jsonb(p) end from profile p left join context_line x on true))
  from ok
$function$;
revoke all on function public.galaxy_my_dialer_lead_card() from public, anon;
grant execute on function public.galaxy_my_dialer_lead_card() to authenticated;
