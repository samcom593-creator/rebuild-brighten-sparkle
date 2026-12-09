-- Call now, "My agents" lane (2026-12-09): a phone number for each agent the owner is about to call.
--
-- Why: 123 active agents had no posted deal in the last 30 days. 42 of them had no number on
-- their profile or on the application they came in on, so they could not be called from the
-- screen. 37 of the 42 have a number on the Ethos call sheet, matched to the agent by licence
-- number. That table is closed to the browser because it also holds carrier money, so this
-- returns the number, the state, where the number came from and whether the agent has a
-- login, and nothing else. 38 of the 89 licensed agents who were not selling had no login and
-- no email on file: no step guide and no onboarding email can reach them, only a call.
-- Owner only. Read only.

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

  return query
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
end;
$$;

revoke all on function public.owner_agent_call_contacts(uuid[]) from public, anon, authenticated;
grant execute on function public.owner_agent_call_contacts(uuid[]) to authenticated;

comment on function public.owner_agent_call_contacts(uuid[]) is
  'Owner only. Whether each agent has a login, and one dialable phone number for the Call now screen: profile, then application, then contracting intake, then the Ethos call sheet (licence-number, email or agent-record matches only).';
