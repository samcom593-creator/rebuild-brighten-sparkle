-- Move the Wisconsin-only seat to its stocked, licensed Veterans lane.
-- Preserve its other lead types, existing switch, and any later owner edit.
update public.dialer_agent_logins as l
set campaigns = array_replace(l.campaigns, 'GXUSVET', 'GXWIVET'),
    states_by_owner = array['WI']::text[],
    updated_at = now()
where l.dialer_user = 'rgonzalez'
  and l.active
  and l.owner_switch
  and l.states_by_owner is null
  and l.types_by_owner is null
  and l.campaigns = array['GXUSVET', 'GXUSFEX', 'GXUSGEN']::text[]
  and (
    select count(*) from public.dialer_agent_logins as candidate
    where candidate.dialer_user = l.dialer_user and candidate.active
  ) = 1
  and exists (
    select 1 from public.agents as a
    where a.user_id = l.user_id and a.status = 'active'
      and not coalesce(a.is_deactivated, false)
      and a.license_status = 'licensed'
      and a.license_states = array['WI']::text[]
  )
  and exists (
    select 1
    from public.dialer_floor_snapshot as floor
    cross join lateral jsonb_array_elements(floor.data -> 'campaigns') as line(campaign)
    where floor.id = 1 and floor.taken_at > now() - interval '5 minutes'
      and line.campaign ->> 'id' = 'GXWIVET'
      and (line.campaign ->> 'active')::boolean
      and (line.campaign ->> 'dialable')::integer > 0
  )
  and not exists (select 1 from public.dialer_pool where id = 1 and live);
