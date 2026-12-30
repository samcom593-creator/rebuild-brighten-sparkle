-- PL-COMMS-TONE-001: a reversed recruiter bounty is a staff matter. It names the recruiter, the recruit and a
-- reason, so it goes to the manager room, not #general. The manager route already exists, switched off.
-- Only moves the post when the staff route is really there, so an event can never be left with no room.
do $$
declare n int;
begin
  update public.messaging_route_rules r set is_enabled = true, updated_at = now()
    from public.messaging_destinations d
   where d.id = r.destination_id and d.purpose = 'manager_ops' and d.is_enabled
     and r.event_type = 'recruiting.bounty_reversed';
  get diagnostics n = row_count;
  if n > 0 then
    update public.messaging_route_rules r set is_enabled = false, updated_at = now()
      from public.messaging_destinations d
     where d.id = r.destination_id and d.purpose in ('general_licensed', 'general_unlicensed')
       and r.event_type = 'recruiting.bounty_reversed' and r.is_enabled;
  end if;
end $$;
