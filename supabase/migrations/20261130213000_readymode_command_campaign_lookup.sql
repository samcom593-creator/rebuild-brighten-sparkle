create or replace function public.readymode_command_board() returns jsonb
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
    'campaigns', coalesce((
      -- Step through the existing campaign index once per distinct name.
      -- A full lead scan competes with the hourly inventory refresh.
      with recursive names(campaign) as (
        (select l.campaign from public.readymode_leads l where l.campaign is not null
          order by l.campaign limit 1)
        union all
        select next_name.campaign from names previous
        cross join lateral (
          select l.campaign from public.readymode_leads l where l.campaign > previous.campaign
          order by l.campaign limit 1
        ) next_name
      )
      select jsonb_agg(campaign order by campaign) from names where nullif(btrim(campaign),'') is not null
    ), '[]'::jsonb),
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
