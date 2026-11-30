-- One preflight is used by both the owner preview and the actual queue write.
create function public.readymode_preview_route(
  p_login text, p_agent_id uuid, p_states text[], p_campaigns text[]
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_login text := lower(btrim(p_login));
  v_name text;
  v_states text[];
  v_campaigns text[];
  v_preview jsonb;
begin
  if not public.is_sam() then raise exception 'Owner access required' using errcode='42501'; end if;
  if v_login is null or v_login !~ '^[a-z0-9][a-z0-9._-]{1,63}$' then
    raise exception 'Enter a valid Readymode login.' using errcode='22023';
  end if;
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
  with matched as materialized (
    select l.phone10,l.state,l.campaign,l.pulled_at
    from public.readymode_leads l
    where l.campaign=any(v_campaigns) and l.state=any(v_states) and l.phone10 ~ '^[0-9]{10}$'
  ), by_phone as (
    select phone10,count(distinct campaign) as campaigns,max(pulled_at) as pulled_at
    from matched group by phone10
  ), by_state as (
    select state,count(distinct phone10) as numbers from matched group by state
  )
  select jsonb_build_object(
    'agent_name',v_name,'states',v_states,'campaigns',v_campaigns,
    'numbers',count(*),'overlap',count(*) filter (where campaigns>1),'inventory_at',max(pulled_at),
    'by_state',(select jsonb_object_agg(s,coalesce(b.numbers,0)) from unnest(v_states) s
      left join by_state b on b.state=s),
    'pending_overlap',(select count(*) from public.readymode_commands c
      where c.kind='assign_states' and c.status='pending' and c.login=v_login
        and c.states && v_states and c.campaigns && v_campaigns)
  ) into v_preview from by_phone;
  return v_preview;
end;
$$;

revoke all on function public.readymode_preview_route(text,uuid,text[],text[]) from public,anon,authenticated;
grant execute on function public.readymode_preview_route(text,uuid,text[],text[]) to authenticated;
insert into public.private_surface_registry(kind,name,why)
  values ('private_function','readymode_preview_route','Owner route eligibility and inventory preview')
on conflict (kind,name) do update set why=excluded.why;

create or replace function public.readymode_queue_command(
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
    v_preview := public.readymode_preview_route(v_login,p_agent_id,p_states,p_campaigns);
    v_name := v_preview->>'agent_name';
    v_states := array(select jsonb_array_elements_text(v_preview->'states'));
    v_campaigns := array(select jsonb_array_elements_text(v_preview->'campaigns'));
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
