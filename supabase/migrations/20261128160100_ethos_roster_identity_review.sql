-- Resolve hierarchy rows against canonical agents. NPN is authoritative.
-- Contact evidence can identify a single candidate only when every matching
-- candidate with a known NPN agrees with the export.
create or replace function public.ethos_callsheet_match_agent(
  p_npn text, p_email text, p_name_key text, p_phone10 text
)
returns table(agent_id uuid, match_kind text)
language sql
stable
set search_path to 'public'
as $function$
  with keys as (
    select root.id,
           nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as alias_npn,
           nullif(regexp_replace(coalesce(root.nipr_number, ''), '[^0-9]', '', 'g'), '') as root_npn,
           (p_email is not null and lower(btrim(pr.email)) = p_email
             and lower(btrim(pr.email)) not like '%@placeholder.apex') as email_match,
           (length(p_name_key) >= 6 and p_name_key in (
             lower(regexp_replace(coalesce(a.display_name, ''), '[^a-zA-Z]', '', 'g')),
             lower(regexp_replace(coalesce(pr.full_name, ''), '[^a-zA-Z]', '', 'g'))
           )) as name_match,
           (length(p_phone10) = 10 and
             right(regexp_replace(coalesce(pr.phone, ''), '[^0-9]', '', 'g'), 10) = p_phone10) as phone_match
      from public.agents a
      join public.agents root on root.id = coalesce(a.canonical_agent_id, a.id)
      left join public.profiles pr on pr.id = a.profile_id or pr.user_id = a.user_id
     where root.canonical_agent_id is null
  ), candidates as (
    select id,
           p_npn is not null and p_npn = alias_npn as exact_match,
           p_npn is not null and (
             (alias_npn is not null and alias_npn <> p_npn) or
             (root_npn is not null and root_npn <> p_npn)
           ) as npn_conflict,
           email_match, name_match, phone_match
      from keys
  ), summary as (
    select array_agg(distinct id) filter (where exact_match and not npn_conflict) as exact_agents,
           array_agg(distinct id) filter (where email_match or name_match or phone_match) as weak_agents,
           bool_or(exact_match and npn_conflict) as conflicting_exact,
           bool_or(npn_conflict and (email_match or name_match or phone_match)) as conflicting_weak,
           bool_or(email_match) as matched_email,
           bool_or(name_match) as matched_name
      from candidates
  )
  select case
           when cardinality(exact_agents) = 1 and not coalesce(conflicting_exact, false) then exact_agents[1]
           when exact_agents is null and not coalesce(conflicting_exact or conflicting_weak, false)
             and cardinality(weak_agents) = 1 then weak_agents[1]
         end,
         case
           when coalesce(conflicting_exact, false) then 'npn_conflict'
           when cardinality(exact_agents) > 1 then 'ambiguous_identity'
           when cardinality(exact_agents) = 1 then 'npn'
           when coalesce(conflicting_weak, false) then 'npn_conflict'
           when cardinality(weak_agents) > 1 then 'ambiguous_identity'
           when cardinality(weak_agents) = 1 then
             case when matched_email then 'email' when matched_name then 'name' else 'phone' end
         end
    from summary;
$function$;

revoke all on function public.ethos_callsheet_match_agent(text, text, text, text) from public, anon, authenticated;

-- Legacy contact enrichment remains for non-Ethos cards. The hierarchy is
-- linked in ensure_agents after trusted NPN enrichment finishes.
create or replace function public.ethos_callsheet_resolve_core()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform pg_advisory_xact_lock(hashtextextended('ethos_callsheet_identity', 0));

  -- 1. Ethos signup sheet (latest complete snapshot), keyed by NPN.
  with snap as (
    select s.id
      from public.ethos_sheet_snapshots s
     where s.status = 'complete'
     order by s.fetched_at desc
     limit 1
  ), sr as (
    select distinct on (r.npn) r.npn, r.mobile, r.email, r.comp_level, r.sub_agency, r.portal_date_raw
      from public.ethos_sheet_rows r
      join snap on snap.id = r.snapshot_id
     where nullif(btrim(r.npn), '') is not null
     order by r.npn, r.row_number desc
  )
  update public.ethos_callsheet_people p
     set phone = coalesce(nullif(btrim(sr.mobile), ''), p.phone),
         email = coalesce(nullif(lower(btrim(sr.email)), ''), p.email),
         comp_level = coalesce(nullif(btrim(sr.comp_level), ''), p.comp_level),
         sub_agency = coalesce(nullif(btrim(sr.sub_agency), ''), p.sub_agency),
         first_seen_on = case
           when sr.portal_date_raw ~ '^\d{1,2}/\d{1,2}/\d{4}$'
             then least(coalesce(p.first_seen_on, to_date(sr.portal_date_raw, 'MM/DD/YYYY')), to_date(sr.portal_date_raw, 'MM/DD/YYYY'))
           else p.first_seen_on
         end,
         first_seen_source = case
           when sr.portal_date_raw ~ '^\d{1,2}/\d{1,2}/\d{4}$'
            and (p.first_seen_on is null or to_date(sr.portal_date_raw, 'MM/DD/YYYY') < p.first_seen_on)
             then 'ethos_portal'
           else p.first_seen_source
         end,
         updated_at = now()
    from sr
   where sr.npn = p.npn;

  -- 1b. Older roster pull, for anyone the sheet snapshot does not carry.
  with er as (
    select distinct on (e.npn) e.npn, e.phone, e.email, e.comp_level, e.subagency
      from public.ethos_roster e
     where nullif(btrim(e.npn), '') is not null
     order by e.npn, e.synced_at desc nulls last
  )
  update public.ethos_callsheet_people p
     set phone = coalesce(p.phone, nullif(btrim(er.phone), '')),
         email = coalesce(p.email, nullif(lower(btrim(er.email)), '')),
         comp_level = coalesce(p.comp_level, nullif(btrim(er.comp_level), '')),
         sub_agency = coalesce(p.sub_agency, nullif(btrim(er.subagency), '')),
         updated_at = now()
    from er
   where er.npn = p.npn
     and (p.phone is null or p.email is null or p.comp_level is null or p.sub_agency is null);

  -- 1c. Non-Ethos cards can use a unique phone from a matching sheet name.
  with snap as (
    select s.id
      from public.ethos_sheet_snapshots s
     where s.status = 'complete'
     order by s.fetched_at desc
     limit 1
  ), byname as (
    select lower(regexp_replace(coalesce(r.first_name, '') || coalesce(r.last_name, ''), '[^a-zA-Z]', '', 'g')) as k,
           min(nullif(btrim(r.mobile), '')) as mobile,
           min(nullif(lower(btrim(r.email)), '')) as email,
           min(nullif(btrim(r.sub_agency), '')) as sub_agency,
           min(nullif(btrim(r.comp_level), '')) as comp_level
      from public.ethos_sheet_rows r
      join snap on snap.id = r.snapshot_id
     group by 1
    having count(distinct regexp_replace(coalesce(r.mobile, ''), '\D', '', 'g')) filter (where nullif(btrim(r.mobile), '') is not null) = 1
  )
  update public.ethos_callsheet_people p
     set phone = b.mobile,
         email = coalesce(p.email, b.email),
         sub_agency = coalesce(p.sub_agency, b.sub_agency),
         comp_level = coalesce(p.comp_level, b.comp_level),
         updated_at = now()
    from byname b
   where not p.on_ethos
     and p.phone is null
     and b.k = p.name_key
     and b.mobile is not null;

  -- 2. Legacy agent attribution for non-Ethos cards.
  update public.ethos_callsheet_people p
     set agent_id = x.agent_id,
         agent_match = x.how,
         updated_at = now()
    from (
      select p2.id as pid, m.agent_id, m.how
        from public.ethos_callsheet_people p2
        cross join lateral (
          select coalesce(a.canonical_agent_id, a.id) as agent_id,
                 case
                   when p2.npn is not null and a.nipr_number = p2.npn then 'npn'
                   when p2.email is not null and lower(pr.email) = p2.email then 'email'
                   else 'name'
                 end as how
            from public.agents a
            left join public.profiles pr on pr.id = a.profile_id
           where (p2.npn is not null and a.nipr_number = p2.npn)
              or (p2.email is not null and lower(pr.email) = p2.email)
              or (
                (a.nipr_number is null or p2.npn is null or a.nipr_number = p2.npn)
                and p2.name_key in (
                  lower(regexp_replace(coalesce(nullif(a.display_name, ''), pr.full_name, ''), '[^a-zA-Z]', '', 'g')),
                  lower(regexp_replace(coalesce(pr.full_name, ''), '[^a-zA-Z]', '', 'g'))
                )
              )
           order by (p2.npn is not null and a.nipr_number = p2.npn) desc,
                    (p2.email is not null and lower(pr.email) = p2.email) desc,
                    (a.status <> 'terminated') desc,
                    (a.canonical_agent_id is null) desc,
                    a.created_at desc
           limit 1
        ) m
       where not p2.on_ethos
    ) x
   where x.pid = p.id;

  -- 3. Phone and email from the agent's own profile when Ethos had none.
  update public.ethos_callsheet_people p
     set phone = coalesce(p.phone, nullif(btrim(pr.phone), '')),
         email = coalesce(p.email, nullif(lower(btrim(pr.email)), '')),
         updated_at = now()
    from public.agents a
    join public.profiles pr on pr.id = a.profile_id
   where not p.on_ethos
     and a.id = p.agent_id
     and (p.phone is null or p.email is null)
     and pr.email not like '%@placeholder.apex';

  -- 4. The Ethos sub-agency head, resolved through the head's own row on the export (NPN-matched above).
  update public.ethos_callsheet_people p
     set sub_agency_agent_id = h.agent_id,
         updated_at = now()
    from public.ethos_callsheet_people h
   where p.sub_agency is not null
     and lower(regexp_replace(p.sub_agency, '[^a-zA-Z]', '', 'g')) like h.name_key || '%'
     and length(h.name_key) >= 8
     and h.agent_id is not null
     and (not h.on_ethos or not exists (
       select 1
         from public.agents a
        where a.id = h.agent_id
          and nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') is not null
          and nullif(regexp_replace(coalesce(h.npn, ''), '[^0-9]', '', 'g'), '') is not null
          and regexp_replace(a.nipr_number, '[^0-9]', '', 'g') <> regexp_replace(h.npn, '[^0-9]', '', 'g')
     ))
     and h.id <> p.id
     and p.sub_agency_agent_id is distinct from h.agent_id;

  -- 5. "With us since": the earliest of the agent record and the application, when earlier than the portal date.
  update public.ethos_callsheet_people p
     set first_seen_on = s.seen_on,
         first_seen_source = s.src,
         updated_at = now()
    from (
      select p2.id as pid, c.seen_on, c.src
        from public.ethos_callsheet_people p2
        cross join lateral (
          select z.seen_on, z.src
            from (
              select coalesce(a.start_date, a.created_at::date) as seen_on, 'agent_record'::text as src
                from public.agents a
               where a.id = p2.agent_id or a.canonical_agent_id = p2.agent_id
              union all
              select ap.created_at::date, 'application'::text
                from public.applications ap
               where p2.email is not null and lower(ap.email) = p2.email
            ) z
           where z.seen_on is not null
           order by z.seen_on asc
           limit 1
        ) c
    ) s
   where s.pid = p.id
     and (p.first_seen_on is null or s.seen_on < p.first_seen_on);
end;
$function$;

revoke all on function public.ethos_callsheet_resolve_core() from public, anon, authenticated;

create or replace function public.ethos_callsheet_resolve()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform public.ethos_callsheet_resolve_core();

  -- AgentLink roster, by NPN.
  with al as (
    select distinct on (r.npn)
           r.npn,
           nullif(btrim(r.phone), '') as phone,
           nullif(lower(btrim(r.email)), '') as email
      from public.agentlink_roster r
     where nullif(btrim(r.npn), '') is not null
       and nullif(btrim(r.phone), '') is not null
     order by r.npn, r.synced_at desc nulls last
  )
  update public.ethos_callsheet_people p
     set phone = al.phone,
         email = coalesce(p.email, al.email),
         updated_at = now()
    from al
   where p.phone is null
     and al.npn = p.npn;

  -- Non-Ethos cards can use a unique phone from a matching roster name.
  with byname as (
    select lower(regexp_replace(coalesce(r.first_name, '') || coalesce(r.last_name, ''), '[^a-zA-Z]', '', 'g')) as k,
           min(nullif(btrim(r.phone), '')) as phone,
           min(nullif(lower(btrim(r.email)), '')) as email
      from public.agentlink_roster r
     where nullif(btrim(r.phone), '') is not null
     group by 1
    having count(distinct right(regexp_replace(r.phone, '\D', '', 'g'), 10)) = 1
  )
  update public.ethos_callsheet_people p
     set phone = b.phone,
         email = coalesce(p.email, b.email),
         updated_at = now()
    from byname b
   where not p.on_ethos
     and p.phone is null
     and b.k = p.name_key
     and length(b.k) >= 8;
end;
$function$;

revoke all on function public.ethos_callsheet_resolve() from public, anon, authenticated;

create or replace function public.ethos_callsheet_sync_roster_core()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_app int := 0;
  v_al int := 0;
begin
  -- Link the people already on the sheet to their agent record first, so nobody is added twice.
  perform public.ethos_callsheet_resolve();

  -- 1. Every agent record in this app that is not on the sheet yet (one per person: aliases are skipped).
  insert into public.ethos_callsheet_people (
    person_key, npn, full_name, name_key, phone, email, agent_id, agent_match, on_ethos, snapshot_on, in_latest_snapshot
  )
  select 'agent:' || a.id::text,
         nullif(btrim(a.nipr_number), ''),
         n.full_name,
         n.name_key,
         nullif(btrim(pr.phone), ''),
         case when pr.email like '%@placeholder.apex' then null else nullif(lower(btrim(pr.email)), '') end,
         a.id,
         'agent_record',
         false,
         current_date,
         true
    from public.agents a
    left join public.profiles pr on pr.id = a.profile_id
    cross join lateral (
      select btrim(coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(a.display_name), ''))) as full_name
    ) n0
    cross join lateral (
      select n0.full_name, lower(regexp_replace(coalesce(n0.full_name, ''), '[^a-zA-Z]', '', 'g')) as name_key
    ) n
   where a.canonical_agent_id is null
     and n.full_name is not null
     and n.full_name !~ '@'
     and length(n.name_key) >= 3
     and not exists (select 1 from public.ethos_callsheet_people x where x.agent_id = a.id)
     and not exists (
       select 1 from public.ethos_callsheet_people x
        where x.npn is not null and x.npn = nullif(btrim(a.nipr_number), '')
     )
     and not exists (
       select 1 from public.ethos_callsheet_people x
        where x.agent_id is null and x.name_key = n.name_key
          and (x.npn is null or nullif(btrim(a.nipr_number), '') is null)
     )
  on conflict (person_key) do nothing;
  get diagnostics v_app = row_count;

  -- A row added from an agent record stays tied to that record, whatever the name-matching step found.
  update public.ethos_callsheet_people p
     set agent_id = substring(p.person_key from 7)::uuid,
         agent_match = 'agent_record'
   where not p.on_ethos
     and p.person_key like 'agent:%'
     and p.agent_id is distinct from substring(p.person_key from 7)::uuid;

  -- 2. Tie people to their AgentLink record: through the agent record, then NPN, then a name that
  --    appears exactly once on the roster.
  update public.ethos_callsheet_people p
     set al_user_id = r.al_user_id, updated_at = now()
    from public.agentlink_roster r
   where p.al_user_id is null
     and (
       (not p.on_ethos and exists (
         select 1 from public.agents a
          where a.al_user_id = r.al_user_id and coalesce(a.canonical_agent_id, a.id) = p.agent_id
       ))
       or (nullif(btrim(r.npn), '') is not null and btrim(r.npn) = p.npn)
     )
     and not exists (select 1 from public.ethos_callsheet_people x where x.al_user_id = r.al_user_id);

  with keyed as (
    select r.al_user_id,
           lower(regexp_replace(coalesce(r.first_name, '') || coalesce(r.last_name, ''), '[^a-zA-Z]', '', 'g')) as k
      from public.agentlink_roster r
  ), once as (
    select k, min(al_user_id) as al_user_id from keyed group by k having count(*) = 1
  )
  update public.ethos_callsheet_people p
     set al_user_id = o.al_user_id, updated_at = now()
    from once o
   where not p.on_ethos
     and p.al_user_id is null
     and length(o.k) >= 8
     and p.name_key = o.k
     and not exists (select 1 from public.ethos_callsheet_people x where x.al_user_id = o.al_user_id);

  -- 3. Everyone on the AgentLink roster who is still not on the sheet.
  insert into public.ethos_callsheet_people (
    person_key, npn, full_name, name_key, phone, email, al_user_id, on_ethos, snapshot_on, in_latest_snapshot
  )
  select 'al:' || r.al_user_id::text,
         nullif(btrim(r.npn), ''),
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         lower(regexp_replace(coalesce(r.first_name, '') || coalesce(r.last_name, ''), '[^a-zA-Z]', '', 'g')),
         nullif(btrim(r.phone), ''),
         nullif(lower(btrim(r.email)), ''),
         r.al_user_id,
         false,
         current_date,
         true
    from public.agentlink_roster r
   where length(regexp_replace(coalesce(r.first_name, '') || coalesce(r.last_name, ''), '[^a-zA-Z]', '', 'g')) >= 3
     and not exists (select 1 from public.ethos_callsheet_people x where x.al_user_id = r.al_user_id)
  on conflict (person_key) do nothing;
  get diagnostics v_al = row_count;

  -- 4. What AgentLink knows: contracts, carriers, last activity, and contact details the sheet lacks.
  update public.ethos_callsheet_people p
     set contracts_total = r.total_contracts,
         contracts_active = r.active_contracts,
         carriers = r.carriers,
         al_last_active_at = r.last_active_at,
         phone = coalesce(p.phone, nullif(btrim(r.phone), '')),
         email = coalesce(p.email, nullif(lower(btrim(r.email)), '')),
         npn = coalesce(p.npn, nullif(btrim(r.npn), '')),
         updated_at = now()
    from public.agentlink_roster r
   where r.al_user_id = p.al_user_id
     and (not p.on_ethos or nullif(btrim(p.npn), '') = nullif(btrim(r.npn), ''));

  -- 5. License: the agent record says so, or the person holds an NPN (issued only to the licensed).
  update public.ethos_callsheet_people p
     set license = a.license_status::text
    from public.agents a
   where a.id = p.agent_id
     and p.license is distinct from a.license_status::text;

  update public.ethos_callsheet_people p
     set license = 'licensed'
   where p.agent_id is null
     and p.license is null
     and (p.npn is not null or p.on_ethos);

  -- 6. A leader for people with no agent record here: the nearest AgentLink upline who has one.
  with recursive up as (
    select r.al_user_id as leaf, r.upline_al_id as up_id, 1 as hop
      from public.agentlink_roster r
     where r.upline_al_id is not null
    union all
    select u.leaf, r.upline_al_id, u.hop + 1
      from up u
      join public.agentlink_roster r on r.al_user_id = u.up_id
     where r.upline_al_id is not null and u.hop < 6
  ), hit as (
    select distinct on (u.leaf) u.leaf, coalesce(a.canonical_agent_id, a.id) as agent_id
      from up u
      join public.agents a on a.al_user_id = u.up_id
     order by u.leaf, u.hop asc, (a.canonical_agent_id is null) desc
  )
  update public.ethos_callsheet_people p
     set sub_agency_agent_id = h.agent_id, updated_at = now()
    from hit h
   where not p.on_ethos
     and p.al_user_id = h.leaf
     and p.agent_id is null
     and p.sub_agency_agent_id is null
     and h.agent_id is not null;

  return jsonb_build_object(
    'ok', true,
    'added_from_app', v_app,
    'added_from_agentlink', v_al,
    'people', (select count(*) from public.ethos_callsheet_people where in_latest_snapshot),
    'with_phone', (select count(*) from public.ethos_callsheet_people where in_latest_snapshot and phone is not null)
  );
end;
$function$;

revoke all on function public.ethos_callsheet_sync_roster_core() from public, anon, authenticated;

create or replace function public.ethos_callsheet_ensure_agents(p_unhide boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  SAM_AGENT_ID constant uuid := '7c3c5581-3544-437f-bfe2-91391afb217d';
  MAIL_KINDS constant text[] := array['course', 'discord', 'hired_whatsapp', 'onboarding_call', 'get_licensed', 'scripts_packet',
                                      'onboarding_call_reminder_d2', 'onboarding_call_reminder_d5', 'onboarding_call_reminder_d10'];
  r record;
  v_agent uuid;
  v_manager uuid;
  v_match text;
  v_current_npn text;
  v_identity_review int := 0;
  v_name text;
  v_code text;
  v_n int;
  v_linked int := 0;
  v_linked_by jsonb := '{}'::jsonb;
  v_created int := 0;
  v_created_names text[] := '{}';
  v_skipped_names text[] := '{}';
  v_mail_parked int := 0;
  v_nipr_backfilled int := 0;
  v_phone_backfilled int := 0;
  v_al_backfilled int := 0;
  v_unhidden_names text[] := '{}';
begin
  perform pg_advisory_xact_lock(hashtextextended('ethos_callsheet_identity', 0));

  for r in
    with people as (
      select p.*,
             nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as previous_npn,
             nullif(regexp_replace(coalesce(p.npn, ''), '[^0-9]', '', 'g'), '') as npn_digits,
             right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), 10) as phone10,
             case when exists (
               select 1 from public.agentlink_roster al
                where al.al_user_id = p.al_user_id
                  and nullif(regexp_replace(coalesce(al.npn, ''), '[^0-9]', '', 'g'), '') =
                      nullif(regexp_replace(coalesce(p.npn, ''), '[^0-9]', '', 'g'), '')
             ) then p.al_user_id end as verified_al_user_id
        from public.ethos_callsheet_people p
        left join public.agents a on a.id = p.agent_id
       where p.on_ethos and p.in_latest_snapshot
    ), claims as materialized (
      select p.*, m.agent_id as matched_agent_id, m.match_kind
        from people p
        cross join lateral public.ethos_callsheet_match_agent(
          p.npn_digits, nullif(lower(btrim(p.email)), ''), p.name_key, p.phone10
        ) m
    )
    select claims.*,
           count(*) over (partition by npn_digits) as npn_claims,
           count(*) over (partition by matched_agent_id) as agent_claims,
           count(*) filter (where match_kind = 'npn') over (partition by matched_agent_id) as exact_claims
      from claims
     order by full_name, id
  loop
    v_agent := r.matched_agent_id;
    v_match := r.match_kind;

    -- Two export rows cannot independently claim one NPN. A unique strong
    -- match takes precedence over competing contact-only claims to an agent.
    if (r.npn_digits is not null and r.npn_claims > 1)
       or (v_agent is not null and r.agent_claims > 1 and (r.exact_claims <> 1 or v_match <> 'npn')) then
      v_agent := null;
      v_match := 'ambiguous_identity';
    end if;

    if v_match is distinct from 'npn' and (
      r.agent_match = 'npn_conflict'
      or (r.npn_digits is not null and r.previous_npn is not null and r.npn_digits <> r.previous_npn)
    ) then
      v_agent := null;
      v_match := 'npn_conflict';
    elsif v_match is null and (r.agent_id is not null or r.agent_match = 'ambiguous_identity') then
      v_match := 'ambiguous_identity';
    end if;

    if v_agent is not null then
      select nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '')
        into v_current_npn
        from public.agents a
       where a.id = v_agent and a.canonical_agent_id is null
       for update;
      if not found then
        v_agent := null;
        v_match := 'ambiguous_identity';
      elsif r.npn_digits is not null and v_current_npn is not null and r.npn_digits <> v_current_npn then
        v_agent := null;
        v_match := 'npn_conflict';
      end if;
    end if;

    if v_match in ('npn_conflict', 'ambiguous_identity') then
      update public.ethos_callsheet_people
         set agent_id = null, agent_match = v_match, updated_at = now()
       where id = r.id and (agent_id is not null or agent_match is distinct from v_match);
      v_identity_review := v_identity_review + 1;
      continue;
    end if;

    if v_agent is not null then
      update public.ethos_callsheet_people p
         set phone = coalesce(p.phone, nullif(btrim(pr.phone), '')),
             email = coalesce(p.email, nullif(lower(btrim(pr.email)), '')),
             updated_at = now()
        from public.agents a
        join public.profiles pr on pr.id = a.profile_id
       where p.id = r.id and a.id = v_agent and pr.email not like '%@placeholder.apex'
         and ((p.phone is null and nullif(btrim(pr.phone), '') is not null)
           or (p.email is null and nullif(btrim(pr.email), '') is not null));
      if v_agent = r.agent_id then
        update public.ethos_callsheet_people
           set agent_match = v_match, updated_at = now()
         where id = r.id and agent_match is distinct from v_match;
        continue;
      end if;

      update public.ethos_callsheet_people set agent_id = v_agent, agent_match = v_match, updated_at = now() where id = r.id;
      update public.agents a set nipr_number = r.npn_digits, updated_at = now()
       where a.id = v_agent and r.npn_digits is not null
         and nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') is null;
      get diagnostics v_n = row_count; v_nipr_backfilled := v_nipr_backfilled + v_n;
      update public.profiles pr set phone = r.phone, updated_at = now()
        from public.agents a
       where a.id = v_agent and pr.id = a.profile_id and pr.phone is null and r.phone is not null;
      get diagnostics v_n = row_count; v_phone_backfilled := v_phone_backfilled + v_n;
      if r.verified_al_user_id is not null then
        update public.agents a set al_user_id = r.verified_al_user_id, updated_at = now()
         where a.id = v_agent and a.al_user_id is null
           and not exists (select 1 from public.agents o where o.al_user_id = r.verified_al_user_id and o.canonical_agent_id is null and coalesce(o.is_deactivated, false) = false);
        get diagnostics v_n = row_count; v_al_backfilled := v_al_backfilled + v_n;
      end if;
      v_linked := v_linked + 1;
      v_linked_by := jsonb_set(v_linked_by, array[v_match], to_jsonb(coalesce((v_linked_by ->> v_match)::int, 0) + 1));
      continue;
    end if;

    v_name := nullif(regexp_replace(initcap(lower(btrim(coalesce(r.full_name, '')))), '\s+', ' ', 'g'), '');
    if r.npn_digits is null or v_name is null then
      v_skipped_names := v_skipped_names || coalesce(r.full_name, r.id::text);
      continue;
    end if;
    v_code := 'ETHOS_' || r.npn_digits;
    if exists (select 1 from public.agents where agent_code = v_code) then
      v_code := v_code || '_' || left(replace(r.id::text, '-', ''), 6);
    end if;
    v_manager := null;
    select a.id into v_manager
      from public.agents a
     where a.id = coalesce(public.fn_canonical_agent_id(r.sub_agency_agent_id), r.sub_agency_agent_id)
       and a.status = 'active' and coalesce(a.is_deactivated, false) = false and coalesce(a.is_inactive, false) = false
       and a.canonical_agent_id is null;
    v_manager := coalesce(v_manager, SAM_AGENT_ID);

    insert into public.agents (
      display_name, agent_code, nipr_number, license_status, status, is_inactive, is_deactivated, onboarding_stage,
      manager_id, al_user_id, origin, account_mode, start_date, notes, metadata)
    values (
      v_name, v_code, r.npn_digits, 'licensed', 'active',
      true,
      false, 'live',
      v_manager,
      case when r.verified_al_user_id is not null
            and not exists (select 1 from public.agents o where o.al_user_id = r.verified_al_user_id and o.canonical_agent_id is null and coalesce(o.is_deactivated, false) = false)
           then r.verified_al_user_id end,
      'import', 'agent', r.first_seen_on,
      'Created from the Ethos hierarchy export (snapshot ' || coalesce(r.snapshot_on::text, 'unknown') || ') by ethos_callsheet_ensure_agents. No login; contact details are on the call sheet.',
      jsonb_strip_nulls(jsonb_build_object(
        'source', 'ethos_hierarchy', 'origin', 'import', 'ethos_person_id', r.id,
        'comp_level', r.comp_level, 'sub_agency', r.sub_agency, 'snapshot_on', r.snapshot_on,
        'created_by', 'ethos_callsheet_ensure_agents')))
    returning id into v_agent;

    insert into public.agent_onboarding_queue (agent_id, email_kind, target_send_at, meta)
    select v_agent, k, 'infinity'::timestamptz,
           jsonb_build_object('parked', 'ethos_hierarchy_import', 'why', 'contracted producer imported from the Ethos hierarchy, not a hire', 'parked_at', now())
      from unnest(MAIL_KINDS) k
    on conflict (agent_id, email_kind) do update
      set target_send_at = 'infinity'::timestamptz,
          meta = coalesce(public.agent_onboarding_queue.meta, '{}'::jsonb)
                 || jsonb_build_object('parked', 'ethos_hierarchy_import', 'why', 'contracted producer imported from the Ethos hierarchy, not a hire', 'parked_at', now())
      where public.agent_onboarding_queue.sent_at is null;
    get diagnostics v_n = row_count; v_mail_parked := v_mail_parked + v_n;

    if exists (select 1 from public.telegram_scheduled_messages t where t.dedupe_key = 'wins_new_hire_' || v_agent::text and t.sent_at is null)
       or exists (select 1 from public.outbox_events o where o.aggregate_type = 'agent' and o.aggregate_id = v_agent and o.event_type = 'agent.hired' and o.processed_at is null) then
      raise exception 'ethos_callsheet_ensure_agents: a hire broadcast was queued for % (%); the is_inactive gate on the hire triggers has changed, refusing to continue', v_name, v_agent;
    end if;

    update public.agent_stage s set stage = 'released_in_field', source = 'mapped', set_at = now()
     where s.agent_id = v_agent and s.stage is distinct from 'released_in_field';
    if found then
      insert into public.agent_stage_events (agent_id, from_stage, to_stage, source)
      values (v_agent, 'online_training', 'released_in_field', 'mapped');
    end if;

    -- A contracted producer is in the field; one with Ethos issued premium is active. Without this the roster reads 'test'.
    update public.agents a
       set training_stage_override = case when coalesce(r.issued_premium, 0) > 0 then 'active'::agent_training_stage else 'field'::agent_training_stage end,
           training_stage_override_at = now(),
           updated_at = now()
     where a.id = v_agent and a.training_stage_override is null;

    update public.agents set is_inactive = false, updated_at = now() where id = v_agent;
    update public.ethos_callsheet_people set agent_id = v_agent, agent_match = 'ethos_hierarchy_created', updated_at = now() where id = r.id;
    v_created := v_created + 1;
    v_created_names := v_created_names || v_name;
  end loop;

  if p_unhide then
    with cand as (
      select distinct a.id, a.display_name
        from public.ethos_callsheet_people p
        join public.agents a on a.id = p.agent_id
       where p.on_ethos and p.in_latest_snapshot
         and coalesce(a.is_inactive, false)
         and a.status = 'active'
         and coalesce(a.is_deactivated, false) = false
         and a.canonical_agent_id is null
         and not public.fn_agent_is_roster_excluded(a.id)
         and not exists (select 1 from auth.users u where u.id = a.user_id and u.banned_until is not null and u.banned_until > now())
         and not exists (select 1 from public.agent_access_suspensions s where s.user_id = a.user_id and s.lifted_at is null)
    ), done as (
      update public.agents a set is_inactive = false, updated_at = now()
        from cand where a.id = cand.id
      returning cand.display_name
    )
    select coalesce(array_agg(display_name), '{}') into v_unhidden_names from done;
  end if;

  return jsonb_build_object(
    'ok', true,
    'linked', v_linked, 'linked_by', v_linked_by,
    'identity_review', v_identity_review,
    'created', v_created, 'created_names', to_jsonb(v_created_names),
    'skipped_no_npn', to_jsonb(v_skipped_names),
    'onboarding_mail_rows_parked', v_mail_parked,
    'nipr_backfilled', v_nipr_backfilled, 'profile_phone_backfilled', v_phone_backfilled, 'al_user_id_backfilled', v_al_backfilled,
    'unhidden', to_jsonb(v_unhidden_names),
    'ethos_people', (select count(*) from public.ethos_callsheet_people where on_ethos and in_latest_snapshot),
    'ethos_people_without_record', (select count(*) from public.ethos_callsheet_people where on_ethos and in_latest_snapshot and agent_id is null));
end;
$function$;

revoke all on function public.ethos_callsheet_ensure_agents(boolean) from public, anon, authenticated;

create or replace function public.ethos_call_sheet_import(p_rows jsonb, p_snapshot_on date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_count int;
  v_new int;
  v_sync jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::app_role) then
    raise exception 'only the owner can load an Ethos export' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'expected a list of rows' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rows);
  if v_count < 1 or v_count > 5000 then
    raise exception 'expected between 1 and 5000 rows, got %', v_count using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('ethos_callsheet_identity', 0));

  drop table if exists pg_temp._ethos_in;
  create temporary table _ethos_in on commit drop as
  select distinct on (person_key) *
    from (
      select
        case when nullif(btrim(r->>'npn'), '') is not null
             then 'npn:' || btrim(r->>'npn')
             else 'name:' || lower(regexp_replace(coalesce(r->>'name', ''), '[^a-zA-Z]', '', 'g'))
        end as person_key,
        nullif(btrim(r->>'npn'), '') as npn,
        btrim(r->>'name') as full_name,
        lower(regexp_replace(coalesce(r->>'name', ''), '[^a-zA-Z]', '', 'g')) as name_key,
        coalesce(nullif(r->>'issued', '')::numeric, 0) as issued_premium,
        coalesce(nullif(r->>'inforce', '')::numeric, 0) as inforce_premium,
        nullif(r->>'p4', '')::numeric as persistency_4m,
        nullif(r->>'p7', '')::numeric as persistency_7m,
        nullif(r->>'p13', '')::numeric as persistency_13m,
        nullif(r->>'cb_total', '')::numeric as chargeback_total,
        nullif(r->>'cb_personal', '')::numeric as chargeback_personal
      from jsonb_array_elements(p_rows) r
     where nullif(btrim(r->>'name'), '') is not null
    ) q
   order by person_key;

  select count(*) into v_count from _ethos_in;
  if v_count < 1 then
    raise exception 'no usable rows: every row needs a name' using errcode = '22023';
  end if;

  -- Carry forward a non-Ethos card and its call history only on a unique
  -- NPN match. A name alone does not transfer another person's record.
  with matches as (
    select i.person_key, i.npn, x.id,
           count(*) over (partition by i.person_key) as cards,
           count(*) over (partition by x.id) as imports
      from _ethos_in i
      join public.ethos_callsheet_people x on not x.on_ethos
      left join public.agents a on a.id = x.agent_id
     where i.npn is not null
       and length(regexp_replace(i.npn, '[^0-9]', '', 'g')) > 0
       and (
         regexp_replace(x.npn, '[^0-9]', '', 'g') = regexp_replace(i.npn, '[^0-9]', '', 'g')
         or (
           nullif(regexp_replace(coalesce(x.npn, ''), '[^0-9]', '', 'g'), '') is null
           and regexp_replace(a.nipr_number, '[^0-9]', '', 'g') = regexp_replace(i.npn, '[^0-9]', '', 'g')
         )
       )
       and (
         nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') is null
         or regexp_replace(a.nipr_number, '[^0-9]', '', 'g') = regexp_replace(i.npn, '[^0-9]', '', 'g')
       )
       and not exists (select 1 from public.ethos_callsheet_people e where e.person_key = i.person_key)
  )
  update public.ethos_callsheet_people p
     set person_key = m.person_key, npn = m.npn, updated_at = now()
    from matches m
   where m.id = p.id and m.cards = 1 and m.imports = 1;

  select count(*) into v_new
    from _ethos_in i
   where not exists (select 1 from public.ethos_callsheet_people p where p.person_key = i.person_key);

  update public.ethos_callsheet_people p
     set on_ethos = false,
         in_latest_snapshot = (p.agent_id is not null or p.al_user_id is not null),
         issued_premium = 0,
         inforce_premium = 0,
         chargeback_total = null,
         chargeback_personal = null,
         updated_at = now()
   where p.on_ethos
     and not exists (select 1 from _ethos_in i where i.person_key = p.person_key);

  insert into public.ethos_callsheet_people as p (
    person_key, npn, full_name, name_key, issued_premium, inforce_premium,
    persistency_4m, persistency_7m, persistency_13m, chargeback_total, chargeback_personal,
    snapshot_on, in_latest_snapshot, on_ethos
  )
  select i.person_key, i.npn, i.full_name, i.name_key, i.issued_premium, i.inforce_premium,
         i.persistency_4m, i.persistency_7m, i.persistency_13m, i.chargeback_total, i.chargeback_personal,
         p_snapshot_on, true, true
    from _ethos_in i
  on conflict (person_key) do update
     set npn = coalesce(excluded.npn, p.npn),
         full_name = excluded.full_name,
         name_key = excluded.name_key,
         issued_premium = excluded.issued_premium,
         inforce_premium = excluded.inforce_premium,
         persistency_4m = excluded.persistency_4m,
         persistency_7m = excluded.persistency_7m,
         persistency_13m = excluded.persistency_13m,
         chargeback_total = excluded.chargeback_total,
         chargeback_personal = excluded.chargeback_personal,
         snapshot_on = excluded.snapshot_on,
         in_latest_snapshot = true,
         on_ethos = true,
         updated_at = now();

  v_sync := public.ethos_callsheet_sync_roster();

  return jsonb_build_object(
    'ok', true,
    'people', v_count,
    'new_people', v_new,
    'identity_review', v_sync #> '{ensure_agents,identity_review}',
    'with_phone', (select count(*) from public.ethos_callsheet_people where in_latest_snapshot and on_ethos and phone is not null),
    'snapshot_on', p_snapshot_on
  );
end;
$function$;

revoke all on function public.ethos_call_sheet_import(jsonb, date) from public, anon;
grant execute on function public.ethos_call_sheet_import(jsonb, date) to authenticated;

-- Contract-state semantics live in the shared evidence function. Tighten
-- only the hierarchy join so this migration preserves those semantics
-- whether the previous function is the original or the C2 contract revision.
do $$
declare
  v_definition text := pg_get_functiondef('public.fn_agent_ethos_evidence(uuid)'::regprocedure);
  v_legacy constant text := $legacy$    and (p.agent_id in (me.id, me.canon)
         or (me.npn is not null and nullif(regexp_replace(coalesce(p.npn, ''), '\D', '', 'g'), '') = me.npn)
         or (me.email is not null and lower(btrim(p.email)) = me.email)
         or (me.name_key <> '' and p.name_key = me.name_key))$legacy$;
  v_verified constant text := $verified$    and p.agent_id in (me.id, me.canon)
    and not coalesce(p.agent_match in ('npn_conflict', 'ambiguous_identity'), false)$verified$;
  v_start integer := strpos(v_definition, v_legacy);
begin
  if strpos(v_definition, v_verified) > 0 then
    return;
  end if;
  if v_start = 0 or strpos(substr(v_definition, v_start + length(v_legacy)), v_legacy) > 0 then
    raise exception 'Ethos hierarchy evidence predicate was not uniquely identified';
  end if;
  execute replace(v_definition, v_legacy, v_verified);
end;
$$;

revoke all on function public.fn_agent_ethos_evidence(uuid) from public, anon, authenticated;
grant execute on function public.fn_agent_ethos_evidence(uuid) to service_role;

-- Detach already-linked conflicts proven by two present, different NPNs.
-- The export row, amounts and call history stay available to the owner.
update public.ethos_callsheet_people p
   set agent_id = null, agent_match = 'npn_conflict', updated_at = now()
  from public.agents a
 where p.on_ethos and p.in_latest_snapshot and a.id = p.agent_id
   and nullif(regexp_replace(coalesce(p.npn, ''), '[^0-9]', '', 'g'), '') <>
       nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '');

create or replace function public.ethos_call_sheet()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select public.ethos_call_sheet_base() as j
  ), rows_with_states as (
    select coalesce(jsonb_agg(
             r || jsonb_build_object('states',
               (select to_jsonb(st.states) from public.fn_agent_lead_states(p.agent_id) st))
             order by r->>'full_name'), '[]'::jsonb) as rows
      from base b
      cross join lateral jsonb_array_elements(b.j->'rows') r
      left join public.ethos_callsheet_people p on p.id = (r->>'id')::uuid
     where not coalesce(p.on_ethos and p.agent_match in ('npn_conflict', 'ambiguous_identity'), false)
  ), owner_review as (
    select coalesce(jsonb_agg(
             jsonb_build_object('id', p.id, 'full_name', p.full_name, 'npn', p.npn, 'reason', p.agent_match)
             order by p.full_name, p.id), '[]'::jsonb) as rows
      from base b
      join public.ethos_callsheet_people p on b.j->>'sees_all' = 'true'
     where p.on_ethos and p.in_latest_snapshot and p.agent_match in ('npn_conflict', 'ambiguous_identity')
  )
  select b.j || jsonb_build_object('rows', w.rows, 'identity_review', r.rows)
    from base b, rows_with_states w, owner_review r;
$function$;

revoke all on function public.ethos_call_sheet() from public, anon;
grant execute on function public.ethos_call_sheet() to authenticated;
