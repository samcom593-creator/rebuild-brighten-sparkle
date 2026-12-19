-- builders-1 (2026-12-19): a leader is someone with a team, not someone holding a role row.
--
-- Measured live: agents.is_manager = true on 22 rows (16 active) but user_roles 'manager' on 1
-- user, and 11 of the 21 agents hired in the last 14 days sit under a leader with no role row.
-- Every My Team leader tool (check-in panel, deadlines, talked status, people facts, states)
-- gated on has_role('manager'), so those leaders got a read-only roster.
--
-- Deliberately NOT done: backfilling user_roles 'manager' for every leader. That role is also
-- the key to ~30 RLS policies with NO team scope (profiles, call_transcripts,
-- licensing_students read/update, ethos_roster, candidate_notes, content_library manage,
-- agent_recruiting_payments manage, ...). Handing it to 16 leaders would show every leader
-- the whole agency's people. Instead one definition, fn_is_team_leader(), opens only the
-- team RPCs below, each of which already scopes rows to the caller's own downline
-- (apex_can_read_agent / crm_can_read_agent_scope walk manager_id AND invited_by_manager_id).
--
-- The client reads the same function (useAuth isTeamLeader), so the screen and the server
-- answer the same question. Function bodies below are the live pg_get_functiondef output
-- with only the gate line changed. Idempotent; sends nothing; writes no rows.

create or replace function public.fn_is_team_leader()
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select auth.uid() is not null and exists (
    select 1
      from public.agents lead
     where lead.user_id = auth.uid()
       and lead.status::text = 'active'
       and not coalesce(lead.is_deactivated, false)
       and exists (
         select 1
           from public.agents d
          where (d.manager_id = lead.id or d.invited_by_manager_id = lead.id)
            and d.id <> lead.id
            and d.status::text = 'active'
            and not coalesce(d.is_deactivated, false)
       )
  );
$function$;

revoke all on function public.fn_is_team_leader() from public, anon;
grant execute on function public.fn_is_team_leader() to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_team_reader()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if public.apex_is_admin() or public.has_role(v_uid, 'va_manager') or public.has_role(v_uid, 'va') then return true; end if;
  if public.has_role(v_uid, 'manager') or public.fn_is_team_leader() then return false; end if;
  raise exception 'not authorized' using errcode = '42501';
end $function$;

CREATE OR REPLACE FUNCTION public.fn_team_lead_agent_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(a.canonical_agent_id, a.id)
    from public.agents a
   where a.user_id = auth.uid()
     and a.status::text = 'active'
     and not coalesce(a.is_deactivated, false)
     and (coalesce(a.is_manager, false)
          or coalesce(a.account_mode, 'agent') = 'manager'
          or public.has_role(auth.uid(), 'manager'::app_role)
          or public.fn_is_team_leader())
   order by (a.canonical_agent_id is null) desc, a.created_at
   limit 1;
$function$;

CREATE OR REPLACE FUNCTION public.team_checkin_workspace(p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '8s'
AS $function$
declare
  admin boolean := public.apex_is_admin();
  today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or (admin or public.has_role(auth.uid(), 'manager') or public.fn_is_team_leader()) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if p_agent_id is not null and public.crm_can_read_agent_scope(p_agent_id) is not true then
    raise exception 'Agent is outside your team' using errcode = '42501';
  end if;

  return (
    with recursive downline as (
      select p_agent_id as id, array[p_agent_id] as path where p_agent_id is not null
      union all
      select child.id, d.path || child.id
      from downline d join public.agents child on coalesce(child.manager_id, child.invited_by_manager_id) = d.id
      where not child.id = any(d.path) and cardinality(d.path) < 25
        and (child.canonical_agent_id is null or child.canonical_agent_id = child.id)
    ), relevant as materialized (
      select a.id, coalesce(nullif(btrim(a.display_name), ''), 'Team member') as name,
             a.next_action_text, a.next_action_due_at, a.next_step_stage_key, a.next_step_due_at,
             a.license_status::text as license,
             a.status::text in ('active','pending') and not coalesce(a.is_deactivated,false)
               and not coalesce(a.is_inactive,false) and not public.fn_agent_is_suspended(a.id) as active
      from public.agents a
      where (p_agent_id is null or exists (select 1 from downline d where d.id = a.id))
        and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
        and coalesce(a.account_mode,'agent') in ('agent','manager','admin')
        and not public.is_placeholder_agent(a.agent_code, a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
        and (admin or public.crm_can_read_agent_scope(a.id))
    ), people_with_sales as materialized (
      select distinct r.id
      from public.v_production_canonical sale
      left join public.v_agent_canonical_map identity on identity.agent_id = sale.agent_id
      join relevant r on r.id = coalesce(identity.canonical_agent_id,sale.agent_id)
      where sale.posted_date <= today and sale.origin is distinct from 'external_daily_gap'
    ), commitments as materialized (
      select m.id::text as key, m.agent_id, r.name, m.commitment as action, m.due_on,
             'Check-in' as source, (admin or m.created_by = auth.uid()) as can_complete
      from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
      where m.completed_at is null
      union all
      select 'followup:' || f.agent_id::text, f.agent_id, r.name, f.note, f.next_on, 'Owner follow-up', false
      from galaxy_operations.production_followups f join relevant r on r.id = f.agent_id
      where admin and f.resolved_at is null
      union all
      select 'action:' || r.id::text, r.id, r.name, coalesce(nullif(btrim(r.next_action_text), ''), 'Review planned next action'),
             r.next_action_due_at, 'Agent next action', false
      from relevant r where r.next_action_due_at is not null
      union all
      select 'stage:' || r.id::text, r.id, r.name, s.next_action_label,
             (r.next_step_due_at at time zone 'America/Phoenix')::date, 'Onboarding milestone', false
      from relevant r
      join public.next_step_stages s on s.stage_key = r.next_step_stage_key and not s.is_terminal
      left join people_with_sales sale on sale.id = r.id
      where r.active and r.next_action_due_at is null and isfinite(r.next_step_due_at)
        and r.next_step_stage_key <> 'first_deal' and sale.id is null
        and (r.next_step_stage_key <> 'hired_unlicensed' or r.license is distinct from 'licensed')
    )
    select jsonb_build_object(
      'today', today,
      'open_count', (select count(*) from commitments),
      'due_count', (select count(*) from commitments where due_on <= today),
      'deadlines', coalesce((select jsonb_agg(to_jsonb(x) order by due_on, name, key) from (
        select * from commitments order by due_on, name, key limit 100
      ) x), '[]'::jsonb),
      'recent_checkins', coalesce((select jsonb_agg(to_jsonb(x) order by agent_id) from (
        select r.id as agent_id, greatest(s.talked_at, max(m.created_at)) as last_checkin
        from relevant r
        left join galaxy_operations.team_contact_status s on s.agent_id = r.id
        left join galaxy_operations.team_checkins m on m.agent_id = r.id
        where p_agent_id is null and (s.agent_id is not null or m.id is not null)
        group by r.id, s.talked_at
      ) x), '[]'::jsonb),
      'history', coalesce((select jsonb_agg(to_jsonb(x) order by created_at desc, id) from (
        select m.id, m.created_at, m.commitment, m.due_on, m.transcript_url, m.completed_at,
               (admin or m.created_by = auth.uid()) as can_edit
        from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
        where m.agent_id = p_agent_id
        order by m.created_at desc, m.id limit 12
      ) x), '[]'::jsonb)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_team_checkin(p_agent_id uuid, p_meeting_id uuid, p_commitment text, p_due_on date, p_transcript_url text, p_complete boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  admin boolean := public.apex_is_admin();
  today date := (now() at time zone 'America/Phoenix')::date;
  saved uuid;
begin
  if auth.uid() is null or (admin or public.has_role(auth.uid(), 'manager') or public.fn_is_team_leader()) is not true
      or public.crm_can_read_agent_scope(p_agent_id) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if p_meeting_id is null or p_complete is null or not exists (
    select 1 from public.agents a where a.id = p_agent_id
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode,'agent') in ('agent','manager','admin')
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ) then
    raise exception 'Check-in subject unavailable' using errcode = '22023';
  end if;
  if p_complete then
    update galaxy_operations.team_checkins m
    set completed_at = coalesce(m.completed_at, now())
    where m.id = p_meeting_id and m.agent_id = p_agent_id and (admin or m.created_by = auth.uid())
    returning m.id into saved;
  else
    if p_due_on is null or nullif(btrim(p_commitment), '') is null then
      raise exception 'Set the next action and deadline' using errcode = '22023';
    end if;
    insert into galaxy_operations.team_checkins as m (id, agent_id, created_by, commitment, due_on, transcript_url)
    select p_meeting_id, p_agent_id, auth.uid(), btrim(p_commitment), p_due_on, nullif(btrim(p_transcript_url), '')
    where p_due_on >= today or exists (
      select 1 from galaxy_operations.team_checkins existing
      where existing.id = p_meeting_id and existing.agent_id = p_agent_id and existing.due_on = p_due_on
    )
    on conflict (id) do update
    set commitment = excluded.commitment, due_on = excluded.due_on, transcript_url = excluded.transcript_url
    where m.agent_id = p_agent_id and (admin or m.created_by = auth.uid())
    returning m.id into saved;
  end if;
  if saved is null then
    raise exception 'The check-in could not be saved. Check the deadline and your access.' using errcode = '22023';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.team_dashboard_contacts(p_agent_ids uuid[])
 RETURNS TABLE(agent_id uuid, name text, talked_at timestamp with time zone, instagram text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '2s'
AS $function$
begin
  if auth.uid() is null or (public.apex_is_admin() or public.has_role(auth.uid(), 'manager') or public.fn_is_team_leader()) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if cardinality(p_agent_ids) > 60 then
    raise exception 'Request up to 60 team members at a time' using errcode = '22023';
  end if;
  return query
    select a.id, a.display_name::text,
      greatest(s.talked_at, ap.last_contacted_at, meeting.created_at), ig.handle
    from public.agents a
    left join public.applications ap on ap.id = a.source_application_id
    left join public.profiles pu on pu.user_id = a.user_id
    left join public.profiles pp on pp.id = a.profile_id
    left join galaxy_operations.team_contact_status s on s.agent_id = a.id
    left join lateral (
      select m.created_at from galaxy_operations.team_checkins m where m.agent_id = a.id
      order by m.created_at desc limit 1
    ) meeting on true
    left join lateral (
      select v.handle
      from (values
        (1, public.fn_instagram_handle(pu.instagram_handle)),
        (2, public.fn_instagram_handle(pp.instagram_handle)),
        (3, public.fn_instagram_handle(ap.instagram_handle))
      ) v(priority, handle)
      where v.handle is not null
      order by v.priority
      limit 1
    ) ig on true
    where a.id = any(p_agent_ids) and public.crm_can_read_agent_scope(a.id)
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode,'agent') in ('agent','manager','admin')
      and a.status::text in ('active','pending') and not coalesce(a.is_deactivated,false)
      and not coalesce(a.is_inactive,false) and not public.fn_agent_is_suspended(a.id)
      and not public.is_placeholder_agent(a.agent_code,a.user_id) and not public.fn_agent_is_roster_excluded(a.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_agent_states_bulk(p_agent_ids uuid[])
 RETURNS TABLE(agent_id uuid, states text[], source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select a.id, st.states, st.source
    from unnest(coalesce(p_agent_ids, '{}'::uuid[])) ids(id)
    join public.agents a on a.id = ids.id
    cross join lateral public.fn_agent_lead_states(a.id) st
   where auth.uid() is not null
     and (public.apex_is_admin() or public.apex_has_any_role(array['manager', 'agency_owner'])
          or (public.fn_is_team_leader() and public.apex_can_read_agent(a.id)))
$function$;
