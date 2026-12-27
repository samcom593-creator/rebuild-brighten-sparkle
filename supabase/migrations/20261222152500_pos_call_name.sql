-- Same live seat, phone and unique policy checks as the existing card.
CREATE OR REPLACE FUNCTION galaxy_operations.dialer_assigned_policy_context(p_phone text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with seat as (
    select l.user_id, l.types_by_owner, s.lead->>'list_id' as list_id
    from public.dialer_agent_logins l join public.dialer_agent_state s using(dialer_user)
    where l.user_id=auth.uid() and l.active and s.status in ('incall','dead','dispo')
      and p_phone = right(regexp_replace(coalesce(nullif(s.lead->>'phone_number',''),s.lead->>'vendor_lead_code',''),'\D','','g'),10)
      and public.is_active_agent_login() and not public.fn_user_login_blocked(l.user_id)
      and not public.fn_user_is_suspended(l.user_id)
  ), candidates as (
    select distinct cl.id, cl.policy_carrier, cl.policy_product, cl.policy_monthly_premium,
      cl.policy_annual_premium, cl.policy_face_amount, cl.policy_date, cl.policy_number, cl.original_agent, cl.age, cl.dob, cl.street_address, cl.city, cl.state, cl.zip, cl.email
    from seat s
    join public.lead_bundle_grants g on g.user_id=s.user_id and g.revoked_at is null
    join public.lead_bundle_items i on i.bundle_id=g.bundle_id and i.removed_at is null and i.phone10=p_phone
      and i.source_kind='marketing'
    join public.client_leads cl on cl.id=i.lead_id
    where public.lead_has_policy_info(cl)
    union
    select cl.id, cl.policy_carrier, cl.policy_product, cl.policy_monthly_premium,
      cl.policy_annual_premium, cl.policy_face_amount, cl.policy_date, cl.policy_number, cl.original_agent, cl.age, cl.dob, cl.street_address, cl.city, cl.state, cl.zip, cl.email
    from seat s join public.client_leads cl on cl.phone_digits=p_phone
    where s.list_id='6001' and 'POL'=any(s.types_by_owner) and public.lead_has_policy_info(cl)
    union
    select cl.id,cl.policy_carrier,cl.policy_product,cl.policy_monthly_premium,cl.policy_annual_premium,
      cl.policy_face_amount,cl.policy_date,cl.policy_number,cl.original_agent,cl.age,cl.dob,cl.street_address,cl.city,cl.state,cl.zip,cl.email
    from seat s join public.dialer_call_first f on f.dialer_user='samtest' and f.kind='policyholder' and f.phone10=p_phone
    join public.client_leads cl on cl.id::text=f.lead_id
    where galaxy_operations.private_pos_seat() and public.lead_has_policy_info(cl)
  )
  select jsonb_build_object('client_name',(select nullif(trim(concat_ws(' ',c.first_name,c.last_name)),'')
      from public.client_leads c where c.id=candidates.id and c.phone_digits=p_phone),
    'carrier',policy_carrier,'product',policy_product,
    'monthly_premium',policy_monthly_premium,'annual_premium',policy_annual_premium,
    'face_amount',policy_face_amount,'policy_date',policy_date,'policy_number',policy_number,'original_agent',original_agent,'age',age,'date_of_birth',dob,'address',street_address,'city',city,'state',state,'zip',zip,'email',email,'standing','Supplier-reported; verify with client')
  from candidates where (select count(*) from candidates)=1
$function$;
revoke all on function galaxy_operations.dialer_assigned_policy_context(text) from public, anon, authenticated;
