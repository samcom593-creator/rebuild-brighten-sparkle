-- Owner-selected Hawaii Veterans line for the active personal seat only.
update public.dialer_agent_logins l
set campaigns=array['GXHIVET']::text[], states_by_owner=array['HI']::text[],
    types_by_owner=array['VET']::text[], updated_at=now()
where l.user_id='811fc5f4-05f4-446e-a916-445ce7fd051f' and l.dialer_user='samtest'
  and l.active and l.campaigns=array['GXTEST']::text[]
  and 'HI'=any(l.states_by_owner) and 'VET'=any(l.types_by_owner)
  and exists (select 1 from public.dialer_floor_snapshot f, jsonb_array_elements(f.data->'campaigns') c,
    jsonb_array_elements(c->'lists') s where f.id=1 and f.taken_at>now()-interval '5 minutes'
    and c->>'id'='GXHIVET' and (c->>'active')::boolean and (s->>'active')::boolean and (s->>'dialable')::int>0)
  and (now() at time zone 'Pacific/Honolulu')::date=date '2026-12-16'
returning dialer_user,campaigns,active;
