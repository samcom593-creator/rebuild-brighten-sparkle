-- Omitted fields must retain their current value so a status change and a reply can overlap.
create or replace function public.apex_update_support_request(
  p_id uuid,
  p_status text,
  p_resolution_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if (p_status is null and p_resolution_note is null)
    or p_status not in ('open','in_progress','waiting_on_requester','resolved','closed') then
    raise exception 'Invalid status or missing reply';
  end if;
  update public.support_requests as request
  set status = coalesce(p_status, request.status),
      resolution_note = case when p_resolution_note is null then request.resolution_note
        else nullif(trim(p_resolution_note), '') end,
      assigned_to = case when p_status in ('in_progress','waiting_on_requester','resolved','closed')
        then auth.uid() else request.assigned_to end,
      resolved_at = case when p_status is null then request.resolved_at
        when p_status in ('resolved','closed') then coalesce(request.resolved_at, now()) else null end,
      updated_at = now()
  where request.id = p_id;
  if not found then raise exception 'Support request not found'; end if;
end;
$$;
