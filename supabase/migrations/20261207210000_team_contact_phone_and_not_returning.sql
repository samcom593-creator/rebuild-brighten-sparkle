-- Owner worklist: phone-first actions (call, text, send login link) and a
-- "not coming back" mark. Leadership scope is inherited from team_dashboard_contacts.
begin;
alter table galaxy_operations.team_contact_status
  add column if not exists not_returning_at timestamptz;

create or replace function public.team_dashboard_contact_extras(p_agent_ids uuid[])
returns table(agent_id uuid, phone text, not_returning_at timestamptz)
language plpgsql stable security definer set search_path = public set statement_timeout = '2s'
as $$
begin
  -- team_dashboard_contacts enforces leadership access, the 60-row cap and roster scope.
  return query
    select c.agent_id,
      coalesce(nullif(btrim(pu.phone),''), nullif(btrim(pp.phone),''),
        case when ap.phone_bad_at is null then nullif(btrim(ap.phone),'') end)::text,
      s.not_returning_at
    from public.team_dashboard_contacts(p_agent_ids) c
    join public.agents a on a.id = c.agent_id
    left join public.profiles pu on pu.user_id = a.user_id
    left join public.profiles pp on pp.id = a.profile_id
    left join public.applications ap on ap.id = a.source_application_id
    left join galaxy_operations.team_contact_status s on s.agent_id = c.agent_id;
end;
$$;
revoke all on function public.team_dashboard_contact_extras(uuid[]) from public, anon;
grant execute on function public.team_dashboard_contact_extras(uuid[]) to authenticated;

create or replace function public.set_team_dashboard_contact(p_agent_id uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '2s'
as $$
declare
  card record;
begin
  select * into strict card from public.team_dashboard_contacts(array[p_agent_id]);
  if p_action not in ('talked','not_returning','returning') then
    raise exception 'Unknown contact action' using errcode = '22023';
  end if;
  insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by, not_returning_at)
  values (p_agent_id, now(), auth.uid(), case when p_action = 'not_returning' then now() end)
  on conflict (agent_id) do update
    set talked_at = greatest(s.talked_at, excluded.talked_at), updated_by = excluded.updated_by,
        not_returning_at = case p_action when 'not_returning' then now()
                                         when 'returning' then null
                                         else s.not_returning_at end;
  return (select to_jsonb(c) from public.team_dashboard_contacts(array[p_agent_id]) c);
end;
$$;
commit;
