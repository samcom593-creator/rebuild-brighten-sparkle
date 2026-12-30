CREATE OR REPLACE FUNCTION public.galaxy_my_policyholder_queue_review()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
 if not galaxy_operations.private_pos_seat() then return '[]'::jsonb; end if;
 with eligible as materialized (
   select f.id, f.state, f.phone10, f.done_at, f.due_at, l.id as client_id,
          coalesce(z.state, left(f.phone10,3)) as zone_key
   from public.dialer_call_first f
   join public.client_leads l on l.id=case when f.lead_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                                         then f.lead_id::uuid end and l.phone_digits=f.phone10
   left join public.us_state_timezones z on z.state=upper(btrim(f.state))
   where f.dialer_user='samtest' and f.kind='policyholder'
     and not coalesce(l.dnc,false)
     and exists (
       select from public.mat_lead_pool c
       where c.source='marketing' and c.phone10=f.phone10 and c.lead_id=l.id
        and c.flags @> '{"pos_inventory":true}' and galaxy_operations.pos_has_policy_leverage(c.flags)
        and not coalesce(c.dnc,false)
        and not c.flags @> '{"true_dnc":true}' and not c.flags @> '{"current_client":true}'
        and not c.flags @> '{"import_review_required":true}'
        and not exists(select 1 from public.lead_contact_dnc d where d.phone10 in (c.phone10,c.flags->>'replaced_phone10'))
        and not exists(select 1 from public.lead_resale_ledger r where r.phone10=c.phone10)
        and not exists(select 1 from public.lead_bundle_items i where i.phone10=c.phone10 and i.removed_at is null)
        and exists(select 1 from galaxy_operations.lead_pool_hold_snapshot h where h.refreshed_at > now()-interval '15 minutes')
        and not exists(select 1 from galaxy_operations.lead_pool_held_phones h where h.phone10 in(c.phone10,c.flags->>'replaced_phone10'))
     )
 ), windows as materialized (
   -- lead_calling_window uses state first, then area code when the state is unknown.
   select k.zone_key,w.callable
   from (select distinct on (zone_key) zone_key,state,phone10 from eligible order by zone_key,id) k
   cross join lateral public.lead_calling_window(k.state,k.phone10) w
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',f.id::text,'first_name',l.first_name,'last_name',l.last_name,'phone',f.phone10,
   'email',l.email,'state',f.state,'city',l.city,'address',l.street_address,'zip',l.zip,'age',l.age,'dob',l.dob,
   'carrier',l.policy_carrier,'product',l.policy_product,'monthly_premium',l.policy_monthly_premium,
   'annual_premium',l.policy_annual_premium,'face_amount',l.policy_face_amount,'policy_date',l.policy_date,
   'policy_number',l.policy_number,'original_agent',l.original_agent,'calling_window_open',w.callable,'due',f.due_at<=now(),
   'attempted',f.done_at is not null
 ) order by f.done_at is not null, (w.callable and f.due_at<=now()) desc nulls last, f.due_at, f.id),'[]'::jsonb) into result
 from eligible f join windows w using(zone_key)
 join public.client_leads l on l.id=f.client_id;
 return result;
end $function$;
