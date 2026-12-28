-- Call floor, round 2 (2026-12-09). Three things the owner asked for after the first night:
--
--   1. A login link from the calling card. 41 of 123 not-selling agents had no login and no
--      email on file, so no step guide and no onboarding email could reach them. The card now
--      issues a personal, single-use link to /claim, the existing "activate my login" page.
--      That page attaches a login to the record that already exists and changes nothing else:
--      not pay, not upline, not licence, not contracting.
--   2. Speed to lead as one number: of the applicants in the last N days, how many got a human
--      contact and the median working minutes it took.
--   3. Team leads get the same "My agents" lane, limited to their own downline.
--
-- Everything a team lead can read or write here is checked against their downline in the
-- database. The owner's functions keep their owner-only gate.

-- ───────────────────────────── team scope ─────────────────────────────

-- The signed-in user's agent record when they lead a team, else null.
create or replace function public.fn_team_lead_agent_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select coalesce(a.canonical_agent_id, a.id)
    from public.agents a
   where a.user_id = auth.uid()
     and a.status::text = 'active'
     and not coalesce(a.is_deactivated, false)
     and (coalesce(a.is_manager, false)
          or coalesce(a.account_mode, 'agent') = 'manager'
          or public.has_role(auth.uid(), 'manager'::app_role))
   order by (a.canonical_agent_id is null) desc, a.created_at
   limit 1;
$$;

revoke all on function public.fn_team_lead_agent_id() from public, anon, authenticated;

-- Everyone whose manager chain leads to p_lead. Same parent rule as the owner dashboard:
-- manager_id first, else the manager who invited them. p_lead is never in the result.
create or replace function public.fn_team_agent_ids(p_lead uuid)
returns table (agent_id uuid)
language sql stable security definer
set search_path = public
as $$
  with recursive edges as materialized (
    select a.id, coalesce(p.canonical_agent_id, p.id) as parent
      from public.agents a
      join public.agents p on p.id = coalesce(a.manager_id, a.invited_by_manager_id)
     where (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
  ), team as (
    select e.id, array[e.id] as path
      from edges e
     where e.parent = p_lead and e.id <> p_lead
    union all
    select e.id, t.path || e.id
      from edges e
      join team t on e.parent = t.id
     where e.id <> p_lead and e.id <> all (t.path)
  )
  select distinct t.id from team t;
$$;

revoke all on function public.fn_team_agent_ids(uuid) from public, anon, authenticated;

-- ───────────────────────────── phone numbers ─────────────────────────────

-- The lookup that owner_agent_call_contacts() shipped with, moved here unchanged so the owner
-- and the team lead read numbers by one rule. No access check: only the two wrappers call it.
create or replace function public.fn_agent_call_contacts_core(p_agent_ids uuid[])
returns table (agent_id uuid, phone text, state text, source text, has_login boolean)
language sql stable security definer
set search_path = public
as $$
  select a.id,
         pick.phone,
         coalesce(nullif(btrim(p.state), ''), nullif(btrim(pu.state), ''), nullif(btrim(sa.state), '')),
         pick.source,
         coalesce(a.user_id, p.user_id) is not null
  from public.agents a
  left join public.profiles p on p.id = a.profile_id
  left join public.profiles pu on pu.user_id = a.user_id
  left join public.applications sa on sa.id = a.source_application_id
  left join lateral (
    select ci.phone_e164 as phone
    from public.contracting_intakes ci
    where ci.agent_id = a.id and ci.phone_e164 ~ '\d'
    order by ci.created_at desc
    limit 1
  ) intake on true
  left join lateral (
    -- Licence number, email and agent-record matches only. A name-only match could be
    -- another person with the same name, and this number is about to be dialled.
    select ep.phone
    from public.ethos_callsheet_people ep
    where ep.agent_id = a.id
      and ep.agent_match in ('npn', 'email', 'agent_record')
      and ep.phone ~ '\d'
    order by ep.in_latest_snapshot desc nulls last, ep.updated_at desc
    limit 1
  ) sheet on true
  left join lateral (
    -- First number that can be dialled: ten digits, with or without a leading 1.
    select v.phone, v.source
    from (values
      (p.phone, 'Profile', 1),
      (pu.phone, 'Profile', 2),
      (case when sa.phone_bad_at is null then sa.phone end, 'Application', 3),
      (intake.phone, 'Contracting intake', 4),
      (sheet.phone, 'Ethos call sheet', 5)
    ) as v(phone, source, pos)
    where regexp_replace(coalesce(v.phone, ''), '\D', '', 'g') ~ '^1?[2-9]\d{9}$'
    order by v.pos
    limit 1
  ) pick on true
  where a.id = any(p_agent_ids);
$$;

revoke all on function public.fn_agent_call_contacts_core(uuid[]) from public, anon, authenticated;

create or replace function public.owner_agent_call_contacts(p_agent_ids uuid[])
returns table (agent_id uuid, phone text, state text, source text, has_login boolean)
language plpgsql stable security definer
set search_path = public
set statement_timeout = '10s'
as $$
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if p_agent_ids is null or cardinality(p_agent_ids) = 0 then
    return;
  end if;
  if cardinality(p_agent_ids) > 2000 then
    raise exception 'Too many agents in one request' using errcode = '22023';
  end if;
  return query select c.agent_id, c.phone, c.state, c.source, c.has_login
                 from public.fn_agent_call_contacts_core(p_agent_ids) c;
end;
$$;

revoke all on function public.owner_agent_call_contacts(uuid[]) from public, anon, authenticated;
grant execute on function public.owner_agent_call_contacts(uuid[]) to authenticated;

-- Team lead: the same lookup, for agents in their own downline only. Ids outside it are
-- dropped, not refused, so a stale list in the browser cannot leak a number.
create or replace function public.team_agent_call_contacts(p_agent_ids uuid[])
returns table (agent_id uuid, phone text, state text, source text, has_login boolean)
language plpgsql stable security definer
set search_path = public
set statement_timeout = '10s'
as $$
declare
  v_lead uuid := public.fn_team_lead_agent_id();
begin
  if auth.uid() is null or v_lead is null then
    raise exception 'Team lead access required' using errcode = '42501';
  end if;
  if p_agent_ids is null or cardinality(p_agent_ids) = 0 then
    return;
  end if;
  if cardinality(p_agent_ids) > 2000 then
    raise exception 'Too many agents in one request' using errcode = '22023';
  end if;
  return query
  select c.agent_id, c.phone, c.state, c.source, c.has_login
    from public.fn_agent_call_contacts_core(
           array(select t.agent_id from public.fn_team_agent_ids(v_lead) t where t.agent_id = any(p_agent_ids))) c;
end;
$$;

revoke all on function public.team_agent_call_contacts(uuid[]) from public, anon, authenticated;
grant execute on function public.team_agent_call_contacts(uuid[]) to authenticated;

comment on function public.team_agent_call_contacts(uuid[]) is
  'Team lead only. Login flag and one dialable number for agents in the caller''s own downline, by the same rule as owner_agent_call_contacts(). Read only.';

-- ───────────────────────────── the team lane's data ─────────────────────────────

-- What a team lead's "My agents" lane reads. Rows come from owner_onboarding_dashboard(), the
-- function the owner's lane reads, so "selling", "licensed" and "contracted" mean one thing on
-- both screens. That function admits only an owner, so it is read as the owner for the one
-- call, then cut down twice before anything is returned: to the caller's own downline, and to
-- the listed fields. No pay rate, no premium, no carrier sheet values, no owner follow-up note.
-- Check-ins come straight from the contact log; a note is returned only to the person who wrote
-- it (for a wrong number, only its digits, so nobody is sent to dial it again).
-- A signed-in user who leads no team gets {"lead": false} and no rows.
create or replace function public.team_call_floor()
returns jsonb
language plpgsql security definer
set search_path = public
set statement_timeout = '20s'
as $$
declare
  v_me uuid := auth.uid();
  v_lead uuid := public.fn_team_lead_agent_id();
  v_owner uuid := public.fn_recruit_sam_user_id();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_prev_sub text := current_setting('request.jwt.claim.sub', true);
  v_prev_claims text := current_setting('request.jwt.claims', true);
  v_team uuid[];
  v_dash jsonb;
begin
  if v_me is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if v_lead is null then
    return jsonb_build_object('lead', false, 'today', v_today, 'agents', '[]'::jsonb);
  end if;
  v_team := array(select t.agent_id from public.fn_team_agent_ids(v_lead) t);
  if cardinality(v_team) = 0 then
    return jsonb_build_object('lead', true, 'today', v_today, 'agents', '[]'::jsonb);
  end if;

  begin
    perform set_config('request.jwt.claim.sub', v_owner::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    v_dash := public.owner_onboarding_dashboard();
    perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
  exception when others then
    -- The block's rollback has already put the caller's identity back; say so plainly and
    -- keep the owner function's own message out of a team lead's browser.
    perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
    raise warning 'team_call_floor: owner dashboard read failed: %', sqlerrm;
    raise exception 'Team data is unavailable right now' using errcode = 'P0001';
  end;

  return jsonb_build_object(
    'lead', true,
    'today', coalesce(v_dash -> 'today', to_jsonb(v_today)),
    'agents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a -> 'id', 'name', a -> 'name', 'active', a -> 'active', 'stage', a -> 'stage',
               'license', a -> 'license', 'license_step', a -> 'license_step', 'has_states', a -> 'has_states',
               'contracted', a -> 'contracted', 'contracted_at', a -> 'contracted_at', 'on_ethos', a -> 'on_ethos',
               'deals_30d', a -> 'deals_30d', 'first_posted', a -> 'first_posted', 'last_posted', a -> 'last_posted',
               'hire_day', a -> 'hire_day', 'record_day', a -> 'record_day', 'field_day', a -> 'field_day',
               'intake_status', a -> 'intake_status', 'delivery_state', a -> 'delivery_state',
               'manager_name', a -> 'manager_name',
               'communications', coalesce(c.records, '[]'::jsonb))
             order by a ->> 'name')
        from jsonb_array_elements(coalesce(v_dash -> 'agents', '[]'::jsonb)) a
        left join lateral (
          select jsonb_agg(jsonb_build_object(
                   'channel', e.channel, 'kind', 'Manual contact', 'status', e.outcome,
                   'note', case when e.created_by = v_me then e.note
                                when e.outcome = 'Bad contact' then nullif(regexp_replace(e.note, '\D', '', 'g'), '')
                           end,
                   'at', e.created_at) order by e.created_at desc) as records
            from (
              select ev.channel, ev.outcome, ev.note, ev.created_by, ev.created_at
                from galaxy_operations.onboarding_contact_events ev
               where ev.agent_id = (a ->> 'id')::uuid
                  or ev.agent_id in (select m.agent_id from public.v_agent_canonical_map m
                                      where coalesce(m.canonical_agent_id, m.agent_id) = (a ->> 'id')::uuid)
               order by ev.created_at desc
               limit 12) e
        ) c on true
       where (a ->> 'id')::uuid = any (v_team)), '[]'::jsonb));
end;
$$;

revoke all on function public.team_call_floor() from public, anon, authenticated;
grant execute on function public.team_call_floor() to authenticated;

comment on function public.team_call_floor() is
  'Team lead only. The agents in the caller''s own downline with the fields the Call now "My agents" lane needs, from the same source as the owner''s lane. No pay, premium or carrier sheet values.';

-- A team lead logs a check-in on one of their own agents. Same table, same rules and the same
-- idempotent event id as owner_log_onboarding_contact().
create or replace function public.team_log_onboarding_contact(
  p_event_id uuid, p_agent_id uuid, p_channel text, p_outcome text, p_note text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_lead uuid := public.fn_team_lead_agent_id();
begin
  if auth.uid() is null or v_lead is null then
    raise exception 'Team lead access required' using errcode = '42501';
  end if;
  if p_event_id is null or nullif(btrim(p_note), '') is null or char_length(btrim(p_note)) > 500 then
    raise exception 'Enter a contact note between 1 and 500 characters' using errcode = '22023';
  end if;
  if not exists (select 1 from public.fn_team_agent_ids(v_lead) t where t.agent_id = p_agent_id) then
    raise exception 'That agent is not on your team' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.agents a where a.id = p_agent_id
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode, 'agent') in ('agent', 'manager')
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ) then
    raise exception 'Agent record unavailable' using errcode = '22023';
  end if;
  insert into galaxy_operations.onboarding_contact_events (id, agent_id, channel, outcome, note, created_by)
  values (p_event_id, p_agent_id, p_channel, p_outcome, btrim(p_note), auth.uid())
  on conflict (id) do nothing;
end;
$$;

revoke all on function public.team_log_onboarding_contact(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.team_log_onboarding_contact(uuid, uuid, text, text, text) to authenticated;

comment on function public.team_log_onboarding_contact(uuid, uuid, text, text, text) is
  'Team lead only. Logs a check-in on an agent in the caller''s own downline. Idempotent on the event id.';

-- ───────────────────────────── login links ─────────────────────────────

-- One row per link issued from the calling card. Only a hash of the link is kept.
create table if not exists galaxy_operations.agent_login_links (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id),
  token_hash text not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by_user_id uuid
);
create index if not exists agent_login_links_agent_at
  on galaxy_operations.agent_login_links(agent_id, created_at desc);
alter table galaxy_operations.agent_login_links enable row level security;
revoke all on galaxy_operations.agent_login_links from public, anon, authenticated;

-- The owner, or a team lead for an agent in their own downline, issues a link for an agent who
-- has no login. The link is shown once and is good for 7 days and one use. Only a record that
-- agent_claim_state() calls claimable gets one (active, no login yet, not a manager).
create or replace function public.team_issue_agent_login_link(p_agent_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_agent uuid := coalesce(public.fn_canonical_agent_id(p_agent_id), p_agent_id);
  v_lead uuid;
  v_state text;
  v_token text;
  v_expires timestamptz := now() + interval '7 days';
begin
  if v_me is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if not coalesce(public.apex_is_admin(), false) then
    v_lead := public.fn_team_lead_agent_id();
    if v_lead is null or not exists (select 1 from public.fn_team_agent_ids(v_lead) t where t.agent_id = v_agent) then
      raise exception 'That agent is not on your team' using errcode = '42501';
    end if;
  end if;
  v_state := coalesce(public.agent_claim_state(v_agent), 'not_found');
  if v_state <> 'claimable' then
    return jsonb_build_object('ok', false, 'reason', v_state);
  end if;
  if (select count(*) from galaxy_operations.agent_login_links l
       where l.agent_id = v_agent and l.created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_links');
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into galaxy_operations.agent_login_links (agent_id, token_hash, created_by, expires_at)
  values (v_agent, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_me, v_expires);
  return jsonb_build_object('ok', true, 'path', '/claim?t=' || v_token, 'expires_at', v_expires);
end;
$$;

revoke all on function public.team_issue_agent_login_link(uuid) from public, anon, authenticated;
grant execute on function public.team_issue_agent_login_link(uuid) to authenticated;

comment on function public.team_issue_agent_login_link(uuid) is
  'Owner, or a team lead for their own downline. Issues a single-use, 7-day link to /claim for an agent with no login. The link attaches a login to the existing record and changes nothing else.';

-- For the claim-account function only: which agent a link is for, while it is still good.
create or replace function public.agent_login_link_resolve(p_token text)
returns uuid
language plpgsql stable security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  return (
    select l.agent_id
      from galaxy_operations.agent_login_links l
     where l.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
       and l.used_at is null
       and l.expires_at > now());
end;
$$;

revoke all on function public.agent_login_link_resolve(text) from public, anon, authenticated;
grant execute on function public.agent_login_link_resolve(text) to service_role;

-- For the claim-account function only: the link was used to create this login.
create or replace function public.agent_login_link_consume(p_token text, p_user_id uuid)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  update galaxy_operations.agent_login_links l
     set used_at = now(), used_by_user_id = p_user_id
   where l.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and l.used_at is null
  returning l.id into v_id;
  return v_id is not null;
end;
$$;

revoke all on function public.agent_login_link_consume(text, uuid) from public, anon, authenticated;
grant execute on function public.agent_login_link_consume(text, uuid) to service_role;

-- ───────────────────────────── speed to lead ─────────────────────────────

-- Applicants from the last p_days Phoenix days (today included): how many got a human contact,
-- how many within the 15 working minutes the recruit queue promises, and the median working
-- minutes to that first contact. Working minutes are 08:00 to 19:00 Phoenix, the same clock the
-- recruit queue uses, so an application at 2am is not counted as six hours late at 8am.
-- "Human contact" is applications.human_first_contact_at: the first call or message a person
-- marked. One tap on Call now sets it.
create or replace function public.fn_recruit_speed_to_lead(p_days int)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  with win as (
    select greatest(1, least(coalesce(p_days, 7), 90)) as days
  ), apps as (
    select a.human_first_contact_at,
           case when a.human_first_contact_at is not null
                then public.fn_phx_business_minutes(a.created_at, a.human_first_contact_at) end as mins
      from public.applications a, win
     where a.created_at >= (((now() at time zone 'America/Phoenix')::date - (win.days - 1))::timestamp at time zone 'America/Phoenix')
       and coalesce(a.is_duplicate, false) = false
       and coalesce(a.record_type, 'application') = 'application'
  )
  select jsonb_build_object(
           'days', (select days from win),
           'applied', count(*)::int,
           'called', count(*) filter (where human_first_contact_at is not null)::int,
           'waiting', count(*) filter (where human_first_contact_at is null)::int,
           'within_15', count(*) filter (where mins <= 15)::int,
           'median_minutes', round((percentile_cont(0.5) within group (order by mins) filter (where mins is not null))::numeric)::int)
    from apps;
$$;

revoke all on function public.fn_recruit_speed_to_lead(int) from public, anon, authenticated;

create or replace function public.owner_speed_to_lead(p_days int default 7)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  return public.fn_recruit_speed_to_lead(p_days);
end;
$$;

revoke all on function public.owner_speed_to_lead(int) from public, anon, authenticated;
grant execute on function public.owner_speed_to_lead(int) to authenticated;

comment on function public.owner_speed_to_lead(int) is
  'Owner only. Applicants in the last N Phoenix days: applied, got a human contact, within 15 working minutes, and median working minutes to first human contact.';
