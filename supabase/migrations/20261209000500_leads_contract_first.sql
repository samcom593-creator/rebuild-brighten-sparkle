-- Contract first (Sam, 2026-12-08: "make sure no end leads").
--
-- Automatic leads went to anyone licensed and interviewed, before a contract
-- existed. In the 14 days to 2026-12-08, 1,693 of 4,094 opened lead numbers
-- (41%) were opened by people with no contract date who had never posted a
-- deal: they cannot write business here, so a lead they close goes elsewhere.
--
-- Rule: the hourly morning leads and the one-time starter pack go only to an
-- agent who has a contract date or has posted a deal (nine working producers
-- have no contract date on file, so a deal counts as proof). It is checked
-- last, so every existing reason on the owner boards reads as before and only
-- a person who would otherwise be handed leads is stopped. It lifts by itself
-- the moment the contract date is recorded.
--
-- Leads an owner drops by hand are not touched (Sam, 2026-12-07).
-- Off switch: system_settings.leads_require_contract = 'false'.
create or replace function public.fn_agent_can_write_business(p_agent_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(lower(btrim((select s.value from public.system_settings s where s.key = 'leads_require_contract'))), 'true') = 'false'
      or exists (select 1 from public.agents a where a.id = p_agent_id and a.contracted_at is not null)
      or exists (select 1 from public.deals d
                  where d.agent_id = p_agent_id
                     or d.agent_id in (select x.id from public.agents x where x.canonical_agent_id = p_agent_id));
$$;
revoke all on function public.fn_agent_can_write_business(uuid) from public, anon, authenticated;
grant execute on function public.fn_agent_can_write_business(uuid) to service_role;

insert into public.system_settings (key, value) values ('leads_require_contract', 'true')
on conflict (key) do nothing;

CREATE OR REPLACE FUNCTION public.fn_morning_lead_candidates()
 RETURNS TABLE(agent_id uuid, user_id uuid, first_name text, full_name text, mode text, last_sign_in_at timestamp with time zone, license_states text[], state_source text, new_leads integer, live_leads integer, eligible boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with pop as (
    select a.id, a.user_id, coalesce(a.account_mode, 'agent') as mode,
           coalesce(nullif(btrim(a.display_name), ''),
                    (select nullif(btrim(pr.full_name), '') from public.profiles pr where pr.id = a.profile_id),
                    'there') as full_name,
           (select u.last_sign_in_at from auth.users u where u.id = a.user_id) as last_sign_in_at
      from public.agents a
     where a.status::text = 'active'
       and coalesce(a.is_deactivated, false) = false
       and coalesce(a.is_inactive, false) = false
       and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
       and a.license_status::text = 'licensed'
       and coalesce(a.account_mode, 'agent') <> 'admin'
       and (a.user_id is null or not public.is_placeholder_agent(a.agent_code, a.user_id))
       and not public.fn_agent_is_roster_excluded(a.id)
  )
  select p.id, p.user_id,
         coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'there'),
         p.full_name, p.mode, p.last_sign_in_at,
         st.states, st.source, ld.new_leads, ld.live_leads,
         v.reason is null, coalesce(v.reason, 'ready')
    from pop p
    left join lateral public.fn_agent_lead_states(p.id) st on true
    cross join lateral (
      select count(*) filter (where i.status = 'new')::int as new_leads, count(*)::int as live_leads
        from public.lead_bundle_grants g
        join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
        join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
       where g.user_id = p.user_id and g.revoked_at is null
    ) ld
    cross join lateral (
      select case
        when p.user_id is null then 'no_login' when not galaxy_operations.lead_recipient_available(p.user_id) then 'departed'
        when p.user_id in (
      select h.user_id from public.lead_agent_holds h where h.lifted_at is null
      union all select x.user_id from galaxy_operations.website_lead_inactivity x where x.reclaim_at<=now()
    ) then 'leads_paused'
    when public.fn_agent_is_suspended(p.id) then 'suspended'
        when public.fn_user_login_blocked(p.user_id) then 'login_banned'
        when public.fn_agent_interview_state(p.id) in ('upcoming', 'missed', 'never') then 'not_interviewed_yet'
        when exists (select 1 from public.lead_agent_holds h where h.user_id = p.user_id and h.lifted_at is null) then 'leads_paused'
        when ld.new_leads >= 10 then 'has_leads'
        when st.states is null then 'license_state_unknown'
        when not public.fn_agent_can_write_business(p.id) then 'not_contracted_yet'
        else null end as reason
    ) v
$function$;

CREATE OR REPLACE FUNCTION public.fn_starter_pack_candidates()
 RETURNS TABLE(agent_id uuid, user_id uuid, first_name text, hired_at timestamp with time zone, days_since_hire integer, license_states text[], state_source text, eligible boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with pop as (
    select a.id, a.user_id, a.created_at, a.license_states, a.source_application_id, a.account_mode,
           coalesce(nullif(split_part(btrim(coalesce(a.display_name, '')), ' ', 1), ''), 'there') as first_name,
           (select u.last_sign_in_at from auth.users u where u.id = a.user_id) as last_sign_in_at,
           (select lower(btrim(pr.email)) from public.profiles pr where pr.id = a.profile_id) as profile_email
      from public.agents a
     where a.status::text = 'active'
       and coalesce(a.is_deactivated, false) = false
       and coalesce(a.is_inactive, false) = false
       and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
       and a.user_id is not null
       and not public.is_placeholder_agent(a.agent_code, a.user_id)
       and not public.fn_agent_is_roster_excluded(a.id)
       and (a.license_status::text = 'licensed' or public.fn_license_stage_rank(a.license_progress) >= 8)
       and a.created_at >= now() - interval '45 days'
  ), app as (
    -- the application on file: the linked one, else the newest non-duplicate application with the login's email
    select p.id as agent_id,
           coalesce(
             (select ap.id from public.applications ap where ap.id = p.source_application_id),
             (select ap.id from public.applications ap
               where p.profile_email is not null and lower(btrim(ap.email)) = p.profile_email
                 and coalesce(ap.is_duplicate, false) = false
               order by ap.created_at desc limit 1)) as application_id
      from pop p
  ), states as (
    select p.id as agent_id,
           (select array_agg(distinct upper(btrim(x)) order by upper(btrim(x)))
              from unnest(coalesce(p.license_states, '{}'::text[])) x
             where upper(btrim(x)) in (select z.state from public.us_state_timezones z)) as s_agent,
           (select array_agg(distinct upper(btrim(x)) order by upper(btrim(x)))
              from public.applications ap, unnest(coalesce(ap.licensed_states, '{}'::text[])) x
             where ap.id = app.application_id
               and upper(btrim(x)) in (select z.state from public.us_state_timezones z)) as s_app_licensed,
           (select array[upper(btrim(ap.state))]
              from public.applications ap
             where ap.id = app.application_id
               and upper(btrim(ap.state)) in (select z.state from public.us_state_timezones z)) as s_app_state,
           (select array[upper(btrim(cp.resident_state))]
              from public.agent_contract_profile cp
             where cp.agent_id = p.id
               and upper(btrim(cp.resident_state)) in (select z.state from public.us_state_timezones z)) as s_resident
      from pop p
      join app on app.agent_id = p.id
  )
  select p.id,
         p.user_id,
         p.first_name,
         p.created_at,
         floor(extract(epoch from now() - p.created_at) / 86400)::int,
         coalesce(st.s_agent, st.s_app_licensed, st.s_app_state, st.s_resident),
         case when st.s_agent is not null then 'agents.license_states'
              when st.s_app_licensed is not null then 'application.licensed_states'
              when st.s_app_state is not null then 'application.state'
              when st.s_resident is not null then 'contract_profile.resident_state'
              else null end,
         v.reason is null,
         coalesce(v.reason, 'ready')
    from pop p
    join states st on st.agent_id = p.id
    cross join lateral (
      select case
        when coalesce(p.account_mode, 'agent') in ('manager', 'admin') then 'manager_seat'
        when not galaxy_operations.lead_recipient_available(p.user_id) then 'departed' when p.user_id in (
      select h.user_id from public.lead_agent_holds h where h.lifted_at is null
      union all select x.user_id from galaxy_operations.website_lead_inactivity x where x.reclaim_at<=now()
    ) then 'leads_paused'
    when public.fn_agent_is_suspended(p.id) then 'suspended'
        when public.fn_user_login_blocked(p.user_id) then 'login_banned'
        when public.fn_agent_interview_state(p.id) in ('upcoming', 'missed', 'never') then 'not_interviewed_yet'
        when p.last_sign_in_at is null or p.last_sign_in_at < p.created_at then 'not_signed_in_since_hire'
        when exists (select 1 from public.lead_bundle_grants g
                       join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
                      where g.user_id = p.user_id and g.revoked_at is null) then 'has_live_lead_bundle'
        when exists (select 1 from public.lead_bundle_grants g
                       join public.lead_bundles b on b.id = g.bundle_id
                      where g.user_id = p.user_id and coalesce(b.criteria ->> 'starter_pack', '') = 'true') then 'starter_pack_already_given'
        when coalesce(st.s_agent, st.s_app_licensed, st.s_app_state, st.s_resident) is null then 'license_state_unknown'
        when not public.fn_agent_can_write_business(p.id) then 'not_contracted_yet'
        else null end as reason
    ) v
$function$;
