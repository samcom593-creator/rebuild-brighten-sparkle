begin;

create table if not exists galaxy_operations.team_contact_status (
  agent_id uuid primary key references public.agents(id),
  talked_at timestamptz,
  updated_by uuid not null
);
alter table galaxy_operations.team_contact_status enable row level security;
revoke all on galaxy_operations.team_contact_status from public, anon, authenticated;

create or replace function public.team_dashboard_contacts(p_agent_ids uuid[])
returns table(agent_id uuid, name text, talked_at timestamptz, instagram text)
language plpgsql stable security definer set search_path = public set statement_timeout = '2s'
as $$
begin
  if auth.uid() is null or (public.apex_is_admin() or public.has_role(auth.uid(), 'manager')) is not true then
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
$$;

create or replace function public.set_team_dashboard_contact(p_agent_id uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '2s'
as $$
declare
  card record;
begin
  select * into strict card from public.team_dashboard_contacts(array[p_agent_id]);
  if p_action <> 'talked' then
    raise exception 'Unknown contact action' using errcode = '22023';
  end if;
  insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by)
  values (p_agent_id, now(), auth.uid())
  on conflict (agent_id) do update
    set talked_at = greatest(s.talked_at, excluded.talked_at), updated_by = excluded.updated_by;
  return (select to_jsonb(c) from public.team_dashboard_contacts(array[p_agent_id]) c);
end;
$$;

-- The existing team summary powers the drop-off ranking. Include a manager's contact timestamp there.
do $migration$
declare
  def text := pg_get_functiondef('public.team_checkin_workspace(uuid)'::regprocedure);
  old_block text := $old$select m.agent_id, max(m.created_at) as last_checkin
        from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
        where p_agent_id is null
        group by m.agent_id$old$;
  new_block text := $new$select r.id as agent_id, greatest(s.talked_at, max(m.created_at)) as last_checkin
        from relevant r
        left join galaxy_operations.team_contact_status s on s.agent_id = r.id
        left join galaxy_operations.team_checkins m on m.agent_id = r.id
        where p_agent_id is null and (s.agent_id is not null or m.id is not null)
        group by r.id, s.talked_at$new$;
begin
  if strpos(def, new_block) = 0 then
    if strpos(def, old_block) = 0 then raise exception 'Team check-in summary changed'; end if;
    execute replace(def, old_block, new_block);
  end if;
end;
$migration$;

revoke all on function public.team_dashboard_contacts(uuid[]), public.set_team_dashboard_contact(uuid,text) from public, anon;
grant execute on function public.team_dashboard_contacts(uuid[]), public.set_team_dashboard_contact(uuid,text) to authenticated;

commit;
