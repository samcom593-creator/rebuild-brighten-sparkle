-- Recruit call queue: also drop active agents who applied under another email.
--
-- 20261219020000 matches an applicant to an agent by email. On 2026-12-23, 7 of the 74 people in
-- v_recruit_sla_queue were active agents who had used a different email on /apply; 4 of the 5
-- licensed rows past the 24-hour limit were two such agents, twice each.
--
-- Added rule: same first name AND same phone (last 10 digits), or same full name AND same recruiter.
-- A phone match alone is not enough, because families share phones. Everything else is unchanged:
-- email match, active and not deactivated only, staff gate, grants. The view is not touched.
-- Mirror for the call sheets: business-ops finance-bot/scripts/recruit_existing_agents.py.

create or replace function public.fn_recruit_queue_agent_app_ids()
returns table (application_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with gate as (
    -- Staff, or a server-side caller with no signed-in user (service role, postgres).
    -- anon has no EXECUTE on this function.
    select (auth.uid() is null or public.api_is_staff() or public.calendar_is_scheduling_staff()) as ok
  ), ag as (
    select g.recruiter_agent_id,
           lower(btrim(v.email)) as email,
           nullif(lower(regexp_replace(btrim(coalesce(v.nm, '')), '\s+', ' ', 'g')), '') as nm,
           right(regexp_replace(coalesce(v.phone, ''), '\D', '', 'g'), 10) as ph
      from public.agents g
      left join public.profiles p on p.user_id = g.user_id
      left join public.profiles pp on pp.id = g.profile_id
      left join auth.users u on u.id = g.user_id
      cross join lateral (values (p.email, p.full_name, p.phone),
                                 (pp.email, pp.full_name, pp.phone),
                                 (u.email, g.display_name, coalesce(p.phone, pp.phone))) as v(email, nm, phone)
     where g.status = 'active'
       and not coalesce(g.is_deactivated, false)
  ), ap as (
    select a.id, a.assigned_agent_id,
           lower(btrim(a.email)) as email,
           lower(regexp_replace(btrim(concat_ws(' ', btrim(a.first_name), btrim(a.last_name))), '\s+', ' ', 'g')) as nm,
           right(regexp_replace(coalesce(a.phone, ''), '\D', '', 'g'), 10) as ph
      from public.applications a
     where (select ok from gate)
  )
  select ap.id from ap join ag on ag.email = ap.email
   where ag.email <> ''
  union
  select ap.id from ap join ag on ag.ph = ap.ph
   where length(ap.ph) = 10
     and split_part(ag.nm, ' ', 1) = split_part(ap.nm, ' ', 1)
  union
  select ap.id from ap join ag on ag.nm = ap.nm and ag.recruiter_agent_id = ap.assigned_agent_id
   where position(' ' in ap.nm) > 0
$$;

revoke all on function public.fn_recruit_queue_agent_app_ids() from public, anon;
grant execute on function public.fn_recruit_queue_agent_app_ids() to authenticated, service_role;
