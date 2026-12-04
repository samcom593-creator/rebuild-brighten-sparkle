begin;

create table if not exists galaxy_operations.team_contact_status (
  agent_id uuid primary key references public.agents(id),
  talked_at timestamptz,
  high_risk boolean not null default false,
  updated_by uuid not null
);
alter table galaxy_operations.team_contact_status enable row level security;
revoke all on galaxy_operations.team_contact_status from public, anon, authenticated;

-- Point reads by the IDs on screen. The homepage's production report never waits on contacts.
create or replace function public.team_dashboard_contacts(p_agent_ids uuid[])
returns table(agent_id uuid, name text, phone text, contact_block text, sms_allowed boolean, talked_at timestamptz, high_risk boolean)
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
      case when ap.do_not_contact_at is null and ap.phone_bad_at is null then
        coalesce(nullif(trim(pu.phone), ''), nullif(trim(pp.phone), ''), nullif(trim(u.phone), ''),
                 nullif(trim(u.raw_user_meta_data ->> 'phone'), ''), nullif(trim(ap.phone), ''), ep.phone)
      end,
      case when ap.do_not_contact_at is not null then 'Do not contact'
           when ap.phone_bad_at is not null then 'Phone marked invalid' end,
      ap.do_not_contact_at is null and ap.phone_bad_at is null and ap.sms_consent_given is distinct from false,
      greatest(s.talked_at, ap.last_contacted_at, meeting.created_at), coalesce(s.high_risk, false)
    from public.agents a
    left join public.profiles pu on pu.user_id = a.user_id
    left join public.profiles pp on pp.id = a.profile_id
    left join auth.users u on u.id = a.user_id
    left join public.applications ap on ap.id = a.source_application_id
    left join lateral (
      select e.phone from public.ethos_callsheet_people e
      where e.agent_id = a.id and e.in_latest_snapshot and nullif(trim(e.phone), '') is not null
      order by e.updated_at desc, e.id limit 1
    ) ep on true
    left join galaxy_operations.team_contact_status s on s.agent_id = a.id
    left join lateral (
      select m.created_at from galaxy_operations.team_checkins m where m.agent_id = a.id
      order by m.created_at desc limit 1
    ) meeting on true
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
  if p_action = 'talked' then
    insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by)
    values (p_agent_id, now(), auth.uid())
    on conflict (agent_id) do update set talked_at = greatest(s.talked_at, excluded.talked_at), updated_by = excluded.updated_by;
  elsif p_action in ('flag','clear') then
    insert into galaxy_operations.team_contact_status (agent_id, high_risk, updated_by)
    values (p_agent_id, p_action = 'flag', auth.uid())
    on conflict (agent_id) do update set high_risk = excluded.high_risk, updated_by = excluded.updated_by;
  else
    raise exception 'Unknown contact action' using errcode = '22023';
  end if;
  return (select to_jsonb(c) from public.team_dashboard_contacts(array[p_agent_id]) c);
end;
$$;

-- My Team already loads this leadership-scoped summary. Keep personal flags independent of silence.
do $migration$
declare
  def text := pg_get_functiondef('public.team_checkin_workspace(uuid)'::regprocedure);
  old_block text := $old$select m.agent_id, max(m.created_at) as last_checkin
        from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
        where p_agent_id is null
        group by m.agent_id$old$;
  new_block text := $new$select r.id as agent_id, greatest(s.talked_at, max(m.created_at)) as last_checkin,
               coalesce(s.high_risk, false) as high_risk
        from relevant r
        left join galaxy_operations.team_contact_status s on s.agent_id = r.id
        left join galaxy_operations.team_checkins m on m.agent_id = r.id
        where p_agent_id is null and (s.agent_id is not null or m.id is not null)
        group by r.id, s.talked_at, s.high_risk$new$;
begin
  if strpos(def, new_block) = 0 then
    if strpos(def, old_block) = 0 then raise exception 'Team check-in summary changed'; end if;
    execute replace(def, old_block, new_block);
  end if;
end;
$migration$;
revoke all on function public.team_dashboard_contacts(uuid[]), public.set_team_dashboard_contact(uuid,text) from public, anon;
grant execute on function public.team_dashboard_contacts(uuid[]), public.set_team_dashboard_contact(uuid,text) to authenticated;
-- Audio is stored as private objects. Only the recorder can replay their own check-ins.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('team-checkin-audio', 'team-checkin-audio', false, 25165824, array['audio/webm','audio/mp4','audio/ogg'])
on conflict (id) do nothing;
do $$
begin
  if not exists (select 1 from storage.buckets where id = 'team-checkin-audio' and not public
    and file_size_limit = 25165824 and allowed_mime_types = array['audio/webm','audio/mp4','audio/ogg']) then
    raise exception 'Check-in audio bucket configuration differs';
  end if;
end;
$$;

create or replace function public.can_access_team_checkin_audio(p_name text)
returns boolean language plpgsql stable security definer set search_path = public
as $$
declare
  parts text[] := string_to_array(p_name, '/');
begin
  if auth.uid() is null or parts[1] is distinct from auth.uid()::text or cardinality(parts) <> 3
     or parts[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or parts[3] !~ '^[0-9a-f-]{36}[.](webm|m4a|ogg)$' then return false; end if;
  return (public.apex_is_admin() or public.has_role(auth.uid(), 'manager')) is true
     and public.crm_can_read_agent_scope(parts[2]::uuid) is true;
end;
$$;
revoke all on function public.can_access_team_checkin_audio(text) from public, anon;
grant execute on function public.can_access_team_checkin_audio(text) to authenticated;

drop policy if exists team_checkin_audio_insert on storage.objects;
create policy team_checkin_audio_insert on storage.objects for insert to authenticated
with check (bucket_id = 'team-checkin-audio' and public.can_access_team_checkin_audio(name));
drop policy if exists team_checkin_audio_read on storage.objects;
create policy team_checkin_audio_read on storage.objects for select to authenticated
using (bucket_id = 'team-checkin-audio' and public.can_access_team_checkin_audio(name));
commit;
