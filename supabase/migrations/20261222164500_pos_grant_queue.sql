-- Owner inventory stays private. Only active, personal assignments enable agent POS.
CREATE OR REPLACE FUNCTION public.galaxy_my_dialer_session()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  r public.dialer_agent_logins%rowtype;
  v_camps text[];
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select l.* into r from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_on_pilot'); end if;
  if not public.is_active_agent_login() or public.fn_user_login_blocked(uid) or public.fn_user_is_suspended(uid) then
    return jsonb_build_object('ok', false, 'reason', 'inactive_account');
  end if;
  v_camps := r.campaigns;
  if (select p.live from public.dialer_pool p where p.id = 1)
     and (r.states_by_owner is not null
          or exists (select 1 from unnest(r.campaigns) c where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST')) then
    v_camps := array['GXPOOL'] || (case when 'GXTEST' = any (r.campaigns) then array['GXTEST'] else '{}'::text[] end);
  end if;
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(v_camps),
    'pos_access', case when galaxy_operations.private_pos_seat() then 'private'
      when public.galaxy_leads_admitted() and exists (
        select 1 from public.lead_bundle_grants g
        join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
        join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null and i.source_kind='marketing'
        join public.client_leads c on c.id=i.lead_id and c.phone_digits=i.phone10
        where g.user_id=uid and g.revoked_at is null and public.lead_has_policy_info(c)
        and not exists(select from public.agent_access_suspensions x where x.user_id=uid and x.lifted_at is null)
      ) then 'assigned' end,
    'referral_only', not exists (
      select from public.agents a where a.user_id=uid and galaxy_operations.verified_carrier_contract(a.id,null)
    ), 'phone', case when r.galaxy_phone_live and coalesce(r.phone_ext, '') <> '' and coalesce(r.phone_secret, '') <> ''
                  then jsonb_build_object('ext', r.phone_ext, 'secret', r.phone_secret) end);
end $function$;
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
    join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
    where public.lead_has_policy_info(cl) and cl.phone_digits=p_phone
      and public.galaxy_leads_admitted()
      and not exists(select from public.agent_access_suspensions x where x.user_id=s.user_id and x.lifted_at is null)
      and not galaxy_operations.website_lead_book_held(i.id)
    union
    select cl.id,cl.policy_carrier,cl.policy_product,cl.policy_monthly_premium,cl.policy_annual_premium,
      cl.policy_face_amount,cl.policy_date,cl.policy_number,cl.original_agent,cl.age,cl.dob,cl.street_address,cl.city,cl.state,cl.zip,cl.email
    from seat s join public.dialer_call_first f on f.dialer_user='samtest' and f.kind='policyholder' and f.phone10=p_phone
    join public.client_leads cl on cl.id::text=f.lead_id
    where galaxy_operations.private_pos_seat() and public.lead_has_policy_info(cl)
      and cl.phone_digits=p_phone
      and not exists(select from public.lead_bundle_items i where i.phone10=p_phone and i.removed_at is null)
  )
  select jsonb_build_object('client_name',(select nullif(trim(concat_ws(' ',c.first_name,c.last_name)),'')
      from public.client_leads c where c.id=candidates.id and c.phone_digits=p_phone),
    'carrier',policy_carrier,'product',policy_product,
    'monthly_premium',policy_monthly_premium,'annual_premium',policy_annual_premium,
    'face_amount',policy_face_amount,'policy_date',policy_date,'policy_number',policy_number,'original_agent',original_agent,'age',age,'date_of_birth',dob,'address',street_address,'city',city,'state',state,'zip',zip,'email',email,'standing','Supplier-reported; verify with client')
  from candidates where (select count(*) from candidates)=1
$function$;
revoke all on function galaxy_operations.dialer_assigned_policy_context(text) from public,anon,authenticated;
-- No bulk client data here. Each number still requires galaxy_assigned_dial_prepare.
create or replace function public.galaxy_my_assigned_pos_items()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid(); pending uuid;
begin
  if uid is null or not coalesce(public.galaxy_my_dialer_session()->>'pos_access'='assigned',false)
    then return '[]'::jsonb; end if;
  select item_id into pending from galaxy_operations.pending_lead_result(uid,null) limit 1;
  return (with eligible as materialized (
    select distinct on(i.phone10) i.id, i.status, i.last_dialed_at
    from public.lead_bundle_grants g
    join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
    join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null and i.source_kind='marketing'
    join public.client_leads c on c.id=i.lead_id and c.phone_digits=i.phone10
    where g.user_id=uid and g.revoked_at is null and public.lead_has_policy_info(c)
      and i.status in ('new','no_answer','callback','appointment') and (i.callback_at is null or i.callback_at<=now())
      and not coalesce(c.dnc,false) and not coalesce(i.attrs @> '{"invalid_number":true}',false)
      and not exists(select from public.lead_contact_dnc d where d.phone10 in (i.phone10,i.attrs->>'replaced_phone10'))
      and not exists(select from galaxy_operations.lead_pool_held_phones h where h.phone10 in (i.phone10,i.attrs->>'replaced_phone10'))
      and exists(select from public.lead_calling_window(i.state,i.phone10) w where w.callable)
    order by i.phone10,(i.id=pending) desc,i.id
  ) select coalesce(jsonb_agg(id order by (id=pending) desc, (status in ('callback','appointment')) desc,last_dialed_at nulls first,id),'[]'::jsonb) from eligible);
end $$;
revoke all on function public.galaxy_my_assigned_pos_items() from public,anon;
grant execute on function public.galaxy_my_assigned_pos_items() to authenticated;
