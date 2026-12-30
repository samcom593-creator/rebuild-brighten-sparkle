-- 2026-12-29: a lead frozen by the book hold (client now has an application or policy) refuses every result,
-- so the result gate kept refusing every other lead (Aisha 12 in a row, Amy 9). Held leads no longer owe a result.
CREATE OR REPLACE FUNCTION galaxy_operations.pending_lead_result(p_user uuid, p_except uuid)
 RETURNS TABLE(item_id uuid, first_name text, revealed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- A lead frozen by the book hold cannot take a result (lead_bundle_item_log refuses it), so it must not
  -- block the next lead. The hold check is slow, so it runs only on leads that already owe a result, newest first.
  select o.item_id, o.first_name, o.revealed_at
  from (
    select r.item_id, i.first_name, r.revealed_at
    from public.lead_phone_reveals r
    join public.lead_bundle_grants g on g.id=r.grant_id and g.user_id=p_user and g.revoked_at is null
    join public.lead_bundle_items i on i.id=r.item_id and i.removed_at is null
    join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
    where r.actor=p_user
      and r.item_id is distinct from p_except
      and r.revealed_at > greatest(now()-interval '12 hours', timestamptz '2026-12-07 23:20:00+00')
      and coalesce(i.status,'new') <> 'do_not_call'
      and not exists (
        select 1 from public.lead_bundle_events e
        where e.item_id=r.item_id and e.actor=p_user and e.at >= r.revealed_at - interval '5 seconds'
          and (e.action in ('followup','to_pipeline') or (e.action='status' and coalesce(e.detail->>'status','') <> 'new')))
    order by r.revealed_at desc
    offset 0
  ) o
  where not galaxy_operations.website_lead_book_held(o.item_id)
  limit 1
$function$;
