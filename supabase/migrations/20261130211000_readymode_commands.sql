create table public.readymode_commands (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  kind text not null check (kind in ('create_login','assign_states','check_activity')),
  login text not null check (login ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  agent_name text,
  agent_id uuid references public.agents(id),
  states text[] not null default '{}',
  campaigns text[] not null default '{}',
  preview jsonb,
  status text not null default 'pending' check (status in ('pending','verified','canceled')),
  resolved_at timestamptz,
  evidence jsonb
);
alter table public.readymode_commands enable row level security;
revoke all on public.readymode_commands from public, anon, authenticated;
create index readymode_commands_time on public.readymode_commands (requested_at desc);
-- Serialize equivalent submissions even if the owner double-clicks or has two tabs open.
create unique index readymode_commands_pending on public.readymode_commands
  (kind,login,states,campaigns) where status='pending';

create function public.readymode_command_board() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_sam() then raise exception 'Owner access required' using errcode='42501'; end if;
  return jsonb_build_object(
    'commands', coalesce((select jsonb_agg(to_jsonb(c) - 'requested_by' order by c.requested_at desc)
      from (select * from public.readymode_commands order by (status='pending') desc,requested_at desc limit 80) c), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.display_name,'states',array(
        select distinct upper(btrim(v)) from unnest(a.license_states) v order by 1))
      order by a.display_name,a.id) from public.agents a
      where a.status::text='active' and not coalesce(a.is_deactivated,false)
        and coalesce(a.canonical_agent_id,a.id)=a.id and a.license_status::text='licensed'
        and cardinality(a.license_states)>0 and nullif(btrim(a.display_name),'') is not null), '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(campaign order by campaign) from
      (select distinct campaign from public.readymode_leads where nullif(btrim(campaign),'') is not null) c), '[]'::jsonb),
    'seats', (select jsonb_build_object('as_of',s.taken_at,'total',s.agent_total,'used',s.agent_assigned)
      from public.readymode_seat_snapshots s order by s.taken_at desc limit 1),
    'signed_in', coalesce((select jsonb_agg(jsonb_build_object(
      'login', u.login, 'last_call', last_call.call_started_at, 'reporting_linked', exists (
        select 1 from public.readymode_agent_aliases a
        where lower(a.agent_raw)=lower(u.login) and a.person_type='agent' and a.agent_id is not null
      )) order by u.login)
      from (select claims from public.readymode_seat_snapshots order by taken_at desc limit 1) s
      cross join lateral (select distinct nullif(btrim(claim->>'account'),'') as login
        from jsonb_array_elements(case when jsonb_typeof(s.claims)='array' then s.claims else '[]'::jsonb end) claim
        where lower(claim->>'licence')='agent' and coalesce(claim->>'inactive','false')='false') u
      left join lateral (select c.call_started_at from public.readymode_dialer_calls c
        where lower(c.agent_raw)=lower(u.login) and c.call_started_at is not null
        order by c.call_started_at desc limit 1) last_call on true
      where u.login is not null), '[]'::jsonb),
    'last_call', (select c.call_started_at from public.readymode_dialer_calls c
      where c.call_started_at is not null order by c.call_started_at desc limit 1),
    'last_import', (select c.imported_at from public.readymode_dialer_calls c
      where c.imported_at is not null order by c.imported_at desc limit 1)
  );
end;
$$;

create function public.readymode_queue_command(
  p_kind text, p_login text, p_agent_name text default null, p_agent_id uuid default null,
  p_states text[] default '{}', p_campaigns text[] default '{}'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_login text := lower(btrim(p_login));
  v_name text := nullif(btrim(p_agent_name),'');
  v_states text[] := '{}';
  v_campaigns text[] := '{}';
  v_preview jsonb;
  v_id uuid;
begin
  if not public.is_sam() then raise exception 'Owner access required' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('create_login','assign_states','check_activity')
    or v_login is null or v_login !~ '^[a-z0-9][a-z0-9._-]{1,63}$' then
    raise exception 'Choose an action and enter a valid Readymode login.' using errcode='22023';
  end if;
  if p_kind='create_login' and (v_name is null or char_length(v_name)>100) then
    raise exception 'Enter the name the dialer should display.' using errcode='22023';
  end if;
  if p_kind='assign_states' then
    select coalesce(array_agg(distinct upper(btrim(s)) order by upper(btrim(s))), '{}')
      into v_states from unnest(p_states) s;
    select coalesce(array_agg(distinct c order by c), '{}')
      into v_campaigns from unnest(p_campaigns) c;
    if cardinality(v_states) not between 1 and 51 or cardinality(v_campaigns) not between 1 and 24 then
      raise exception 'Select states and campaigns for this route.' using errcode='22023';
    end if;
    select a.display_name into v_name from public.agents a where a.id=p_agent_id
      and a.status::text='active' and not coalesce(a.is_deactivated,false)
      and coalesce(a.canonical_agent_id,a.id)=a.id and a.license_status::text='licensed'
      and v_states <@ array(select upper(btrim(s)) from unnest(a.license_states) s)
      and not exists (select 1 from unnest(v_states) s where not exists
        (select 1 from public.us_state_timezones z where z.state=s));
    if v_name is null then
      raise exception 'Choose an active licensed agent and states listed on that agent’s license record.' using errcode='22023';
    end if;
    if exists (select 1 from public.readymode_agent_aliases r where lower(r.agent_raw)=v_login
      and r.agent_id is not null and r.agent_id<>p_agent_id) then
      raise exception 'That dialer login is already linked to another Galaxy agent.' using errcode='22023';
    end if;
    if exists (select 1 from unnest(v_campaigns) c where not exists
      (select 1 from public.readymode_leads l where l.campaign=c)) then
      raise exception 'Choose campaigns from the synced Readymode inventory.' using errcode='22023';
    end if;
    with eligible as (
      select l.phone10, l.campaign, l.pulled_at
      from public.readymode_leads l
      where l.campaign=any(v_campaigns) and l.state=any(v_states) and l.phone10 ~ '^[0-9]{10}$'
    ), by_phone as (
      select phone10,count(distinct campaign) as campaigns,max(pulled_at) as pulled_at
      from eligible group by phone10
    )
    select jsonb_build_object('numbers',count(*),'overlap',count(*) filter (where campaigns>1),
      'inventory_at',max(pulled_at)) into v_preview from by_phone;
  end if;

  insert into public.readymode_commands (requested_by,kind,login,agent_name,agent_id,states,campaigns,preview)
  values (auth.uid(),p_kind,v_login,case when p_kind<>'check_activity' then v_name end,
    case when p_kind='assign_states' then p_agent_id end,v_states,v_campaigns,v_preview)
  on conflict (kind,login,states,campaigns) where status='pending' do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from public.readymode_commands
    where kind=p_kind and login=v_login and states=v_states and campaigns=v_campaigns
      and status='pending' and (p_kind<>'assign_states' or agent_id=p_agent_id)
      and (p_kind<>'create_login' or agent_name=v_name);
    if v_id is null then raise exception 'This login already has a conflicting command. Review it before queuing another.' using errcode='22023'; end if;
  end if;
  return v_id;
end;
$$;

create function public.readymode_resolve_command(p_id uuid, p_result text, p_native_ids text[] default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare v_kind text;
begin
  if not public.is_sam() then raise exception 'Owner access required' using errcode='42501'; end if;
  select kind into v_kind from public.readymode_commands where id=p_id and status='pending' for update;
  if v_kind is null or p_result is null or p_result not in ('verified','canceled') then
    raise exception 'This command is no longer pending.' using errcode='22023';
  end if;
  if p_result='verified' and (v_kind='check_activity' or coalesce(cardinality(p_native_ids),0) not between 1 and 51
    or (v_kind='create_login' and cardinality(p_native_ids)<>1)
    or exists (select 1 from unnest(p_native_ids) i where i is null or i !~ '^[0-9]{1,15}$')) then
    raise exception 'Enter the Readymode user or playlist ID from the verified vendor screen.' using errcode='22023';
  end if;
  update public.readymode_commands set status=p_result,resolved_at=now(),
    evidence=case when p_result='verified'
      then jsonb_build_object('source','owner_readback','native_ids',p_native_ids) end
  where id=p_id;
end;
$$;

create function public.readymode_reconcile_activity_commands() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  with matches as materialized (
    select q.id,c.external_call_id,c.call_started_at
    from public.readymode_commands q cross join lateral (
      select c.external_call_id,c.call_started_at
      from public.readymode_dialer_calls c
      left join public.readymode_call_campaign_evidence e on e.call_id=c.id
      where lower(c.agent_raw)=q.login and c.call_started_at>=q.requested_at
        and (case when nullif(btrim(e.call_type),'') is not null then lower(btrim(e.call_type))
                  else lower(btrim(c.campaign_name)) end)='dialer'
      order by c.call_started_at,c.id limit 1
    ) c
    where q.kind='check_activity' and q.status='pending'
    order by q.requested_at limit 60 for update of q skip locked
  )
  update public.readymode_commands q set status='verified',resolved_at=now(),
    evidence=jsonb_build_object('source','call_log','call_id',m.external_call_id,'call_at',m.call_started_at)
  from matches m where q.id=m.id and q.status='pending';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.readymode_command_board(), public.readymode_queue_command(text,text,text,uuid,text[],text[]),
  public.readymode_resolve_command(uuid,text,text[]), public.readymode_reconcile_activity_commands() from public, anon, authenticated;
grant execute on function public.readymode_command_board(), public.readymode_queue_command(text,text,text,uuid,text[],text[]),
  public.readymode_resolve_command(uuid,text,text[]) to authenticated;
grant execute on function public.readymode_reconcile_activity_commands() to service_role;

insert into public.private_surface_registry (kind,name,why) values
  ('private_table','readymode_commands','Owner dialer account and routing commands'),
  ('private_function','readymode_command_board','Owner command and seat inventory'),
  ('private_function','readymode_queue_command','Owner command request'),
  ('private_function','readymode_resolve_command','Owner vendor result')
on conflict (kind,name) do update set why=excluded.why;

select cron.schedule('apex-readymode-command-activity', '7,17,27,37,47,57 * * * *',
  'select public.readymode_reconcile_activity_commands()');
