-- Keep the live access checks, return types and audit behavior for each card
-- action. One item must never require building the entire protected book.
do $migration$
declare
  action regprocedure;
  original text;
  old_check constant text := 'i.id not in (select item_id from public.policy_repost_blocked_items)';
  new_check constant text := 'not galaxy_operations.website_lead_book_held(i.id)';
begin
  foreach action in array array[
    'public.my_lead_phone_grant(uuid)'::regprocedure,
    'public.my_lead_dial_tap(uuid)'::regprocedure,
    'public.my_lead_detail_raw(uuid)'::regprocedure,
    'public.my_lead_source_history_raw(uuid)'::regprocedure,
    'public.lead_bundle_item_set(uuid,text,text)'::regprocedure,
    'public.lead_bundle_item_log(uuid,text,text,text)'::regprocedure,
    'public.lead_bundle_followup_set(uuid,timestamptz,text)'::regprocedure,
    'public.lead_item_add_recording(uuid,text,jsonb)'::regprocedure
  ] loop
    original := pg_get_functiondef(action);
    if (length(original)-length(replace(original,old_check,''))) <> length(old_check) then
      raise exception 'Expected exactly one existing book check in %', action;
    end if;
    execute replace(original,old_check,new_check);
  end loop;
end $migration$;
