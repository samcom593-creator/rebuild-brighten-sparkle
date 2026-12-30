-- Owner worklist: "On track" mark. Sam goes down the new-agent list on Home and taps
-- On track for anyone who is fine; the row goes green, stops flagging overdue and
-- moves below the agents who still need him. It does not count as a conversation
-- (talked_at is untouched). Leadership scope is inherited from team_dashboard_contacts.
begin;
alter table galaxy_operations.team_contact_status
  add column if not exists on_track_at timestamptz;

-- Return type gains on_track_at, so the function is recreated.
drop function if exists public.team_dashboard_contact_extras(uuid[]);
create function public.team_dashboard_contact_extras(p_agent_ids uuid[])
returns table(agent_id uuid, phone text, not_returning_at timestamptz, on_track_at timestamptz)
language plpgsql stable security definer set search_path = public set statement_timeout = '2s'
as $$
begin
  -- team_dashboard_contacts enforces leadership access, the 60-row cap and roster scope.
  return query
    select c.agent_id,
      coalesce(nullif(btrim(pu.phone),''), nullif(btrim(pp.phone),''),
        case when ap.phone_bad_at is null then nullif(btrim(ap.phone),'') end)::text,
      s.not_returning_at,
      s.on_track_at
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
  marks_only boolean := p_action in ('on_track','off_track');
begin
  select * into strict card from public.team_dashboard_contacts(array[p_agent_id]);
  if p_action not in ('talked','not_returning','returning','on_track','off_track') then
    raise exception 'Unknown contact action' using errcode = '22023';
  end if;
  insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by, not_returning_at, on_track_at)
  values (p_agent_id, case when not marks_only then now() end, auth.uid(),
          case when p_action = 'not_returning' then now() end,
          case when p_action = 'on_track' then now() end)
  on conflict (agent_id) do update
    set talked_at = case when marks_only then s.talked_at else greatest(s.talked_at, excluded.talked_at) end,
        updated_by = excluded.updated_by,
        not_returning_at = case p_action when 'not_returning' then now()
                                         when 'returning' then null
                                         else s.not_returning_at end,
        on_track_at = case p_action when 'on_track' then now()
                                    when 'off_track' then null
                                    when 'not_returning' then null
                                    else s.on_track_at end;
  return (
    select to_jsonb(c) || jsonb_build_object('not_returning_at', s.not_returning_at, 'on_track_at', s.on_track_at)
    from public.team_dashboard_contacts(array[p_agent_id]) c
    left join galaxy_operations.team_contact_status s on s.agent_id = c.agent_id
  );
end;
$$;
revoke all on function public.set_team_dashboard_contact(uuid, text) from public, anon;
grant execute on function public.set_team_dashboard_contact(uuid, text) to authenticated;
commit;
