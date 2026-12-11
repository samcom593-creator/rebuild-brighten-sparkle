-- Today's published Galaxy recordings for one floor seat, in Phoenix business time.
create or replace function public.galaxy_owner_seat_recordings(p_login text, p_sales boolean)
returns table(call_id uuid, started_at timestamptz, result text)
language sql stable security definer set search_path = '' as $$
  select distinct c.id, c.call_started_at, c.disposition
  from public.readymode_dialer_calls c
  where auth.uid() is not null and public.is_owner()
    and c.raw->>'source' = 'galaxy_dialer'
    and lower(c.agent_raw) = lower(p_login)
    and c.call_started_at >= date_trunc('day', now() at time zone 'America/Phoenix') at time zone 'America/Phoenix'
    and (not p_sales or upper(trim(c.disposition)) in ('SALE','SOLD','COMPLETED SALE'))
    and exists (select 1 from public.readymode_call_audio a where a.call_id = c.id)
  order by c.call_started_at desc, c.id
$$;
revoke all on function public.galaxy_owner_seat_recordings(text,boolean) from public,anon;
grant execute on function public.galaxy_owner_seat_recordings(text,boolean) to authenticated;
