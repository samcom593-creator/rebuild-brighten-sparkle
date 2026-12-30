-- An appointment moved to a new time from the lead card's follow-up box was saved as a plain callback, so it left the
-- appointment count and its reminder said "Callback" (proven 2026-12-28 in a rolled-back run). It now stays an appointment.
-- Nothing else in the function changes.

CREATE OR REPLACE FUNCTION public.lead_bundle_followup_set(p_item uuid, p_callback_at timestamp with time zone, p_next_action text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare b uuid;
begin
 select i.bundle_id into b from public.lead_bundle_items i join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null where i.id = p_item and i.removed_at is null and not galaxy_operations.website_lead_book_held(i.id);
 if b is null then raise exception 'That lead is no longer assigned.' using errcode = '22023'; end if;
 if not (public.can_view_sold_calls() or exists(select 1 from public.lead_bundle_grants g
    where g.bundle_id = b and g.user_id = auth.uid() and g.revoked_at is null)) then
   raise exception 'This lead is not assigned to you.' using errcode = '42501';
 end if;
 if exists(select 1 from public.lead_bundle_items i join public.lead_contact_dnc d using(phone10) where i.id = p_item)
 or exists(select 1 from public.lead_bundle_items i join public.mat_lead_pool m using(phone10) where i.id=p_item and ((m.flags @> '{"current_client":true}' and m.phone10 not in (select release.phone10 from public.released_book_phones release)) or m.flags @> '{"import_review_required":true}')) then
   raise exception 'This lead is held and cannot be scheduled.' using errcode = '23514';
 end if;
 update public.lead_bundle_items set callback_at = p_callback_at, next_action = left(nullif(btrim(p_next_action), ''), 500),
   status = case when p_callback_at is null or status = 'appointment' then status else 'callback' end,
   status_at = now(), status_by = auth.uid() where id = p_item;
 insert into public.lead_bundle_events(bundle_id, item_id, user_id, actor, action, detail)
 values(b, p_item, auth.uid(), auth.uid(), 'followup', jsonb_build_object('callback_at',p_callback_at,'next_action',left(p_next_action,500)));
 return jsonb_build_object('ok',true);
end $function$;
