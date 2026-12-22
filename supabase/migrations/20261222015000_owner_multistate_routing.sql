-- The local Veterans seat sync still submits a Hawaii-only campaign list for
-- the personal production login. Preserve explicit owner selections for that
-- one seat until the worker is updated, without changing another samtest row,
-- agent grants, phone permissions, calling windows, or any live call.
-- Dec 21 SuranceBay renewal notice confirms the listed non-HI territories
-- through Dec 31, 2026; HI was already approved on this seat.
create or replace function galaxy_operations.owner_multistate_routing()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  approved constant text[] := array['CO','GA','HI','IL','MN','OH','OK','OR','TN','TX','WA','WI'];
  routes text[];
begin
  -- Only the legacy worker's nonempty HI-only write, with unchanged owner
  -- controls. Explicit changes to permissions or activation always win.
  if new.user_id <> '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
     or new.dialer_user <> 'samtest' or old.dialer_user <> 'samtest'
     or not (new.active and old.active and new.owner_switch and old.owner_switch)
     or new.states_by_owner is distinct from old.states_by_owner
     or new.types_by_owner is distinct from old.types_by_owner
     or coalesce(cardinality(new.states_by_owner),0) < 2
     or new.types_by_owner is null
     or coalesce(cardinality(new.campaigns),0)=0
     or not (new.campaigns <@ array['GXHIVET','GXHIFEX','GXHIBEN']::text[])
     or (now() at time zone 'America/Phoenix')::date > date '2026-12-31'
     or exists(select from galaxy_operations.dialer_seat_eval() e where e.user_id=new.user_id and e.block is not null)
     or not exists(select from public.agents a where a.user_id=new.user_id and a.status='active'
                    and a.license_status='licensed' and not coalesce(a.is_deactivated,false)
                    and not coalesce(a.is_inactive,false))
  then return new; end if;

  select array_agg(distinct c->>'id' order by c->>'id') into routes
  from public.dialer_floor_snapshot f
  cross join lateral jsonb_array_elements(coalesce(f.data->'campaigns','[]'::jsonb)) c
  where f.id=1 and f.taken_at > now()-interval '5 minutes'
    and c->>'id' ~ '^GX[A-Z]{2}(VET|FEX|BEN|GEN|MTG)$'
    and (c->>'active')::boolean
    and substr(c->>'id',3,2)=any(approved)
    and substr(c->>'id',3,2)=any(new.states_by_owner)
    and exists(select from unnest(new.types_by_owner) t where left(t,3)=right(c->>'id',3))
    and exists(select from public.agents a where a.user_id=new.user_id
       and a.status='active' and a.license_status='licensed'
       and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
       and (a.license_states is null or substr(c->>'id',3,2)=any(a.license_states)))
    and exists(select from jsonb_array_elements(coalesce(c->'lists','[]'::jsonb)) l
                where (l->>'active')::boolean and (l->>'total')::integer>0);
  -- Do not rewrite from an empty/stale snapshot. Native campaign and
  -- recipient-local calling windows still determine when each lead may dial.
  if coalesce(cardinality(routes),0)>0 then new.campaigns:=routes; end if;
  return new;
end $$;
revoke all on function galaxy_operations.owner_multistate_routing() from public,anon,authenticated;
drop trigger if exists owner_multistate_routing on public.dialer_agent_logins;
create trigger owner_multistate_routing before update of campaigns on public.dialer_agent_logins
for each row when (new.user_id='811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid)
execute function galaxy_operations.owner_multistate_routing();

-- Correct already narrowed campaigns now; the guard is intentionally limited
-- to the saved selection, active seat, current evidence and this owner login.
update public.dialer_agent_logins
set campaigns=campaigns,updated_at=now()
where user_id='811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
  and dialer_user='samtest' and active and owner_switch
  and cardinality(states_by_owner)>1
  and cardinality(campaigns)>0
  and campaigns <@ array['GXHIVET','GXHIFEX','GXHIBEN']::text[];
