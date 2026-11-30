-- Reject new undated follow-ups. Existing undated rows remain visible for repair.
create or replace function public.require_lead_outcome_time()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status in ('callback','appointment') and new.callback_at is null
     and (tg_op = 'INSERT' or old.status is distinct from new.status or old.callback_at is not null) then
    raise exception 'Choose a date and time for the follow-up.' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.require_lead_outcome_time() from public, anon, authenticated;

drop trigger if exists lead_outcome_requires_time on public.lead_bundle_items;
create trigger lead_outcome_requires_time
before insert or update of status, callback_at on public.lead_bundle_items
for each row execute function public.require_lead_outcome_time();

-- Set the agreed time and record the actual outcome in a single transaction using existing authorization.
create or replace function public.my_lead_schedule_outcome(
  p_item uuid, p_status text, p_callback_at timestamptz, p_note text default null, p_recording_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to save a follow-up.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('callback','appointment')
     or p_callback_at is null or p_callback_at <= now() then
    raise exception 'Choose a future date and time for the callback or appointment.' using errcode = '22023';
  end if;
  perform public.lead_bundle_followup_set(p_item, p_callback_at, (
    select i.next_action from public.lead_bundle_items i where i.id = p_item
  ));
  return public.lead_bundle_item_log(p_item, p_status, p_note, p_recording_path);
end;
$$;

revoke all on function public.my_lead_schedule_outcome(uuid,text,timestamptz,text,text) from public, anon, authenticated;
grant execute on function public.my_lead_schedule_outcome(uuid,text,timestamptz,text,text) to authenticated;
