-- Only the existing assigned-file and live-call readers may use this fallback.
-- Do not select a household member or guess between multiple source policies.
create or replace function galaxy_operations.lead_policy_summary(ph text,first_nm text,last_nm text)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select case when count(*)=1 then (jsonb_agg(info)->0) end from (
    select jsonb_strip_nulls(jsonb_build_object(
      'existing_policy_carrier',public.mask_lead_phone_text(l.policy_carrier),
      'existing_policy_product',public.mask_lead_phone_text(l.policy_product),
      'existing_policy_date',l.policy_date,
      'existing_policy_face_amount',l.policy_face_amount,
      'existing_policy_monthly_premium',l.policy_monthly_premium,
      'existing_policy_annual_premium',l.policy_annual_premium,
      'original_agent',public.mask_lead_phone_text(l.original_agent))) info
    from public.client_leads l
    where l.phone_digits=ph and ph ~ '^[0-9]{10}$'
      and length(trim(first_nm))>1 and length(trim(last_nm))>1
      and lower(trim(l.first_name))=lower(trim(first_nm))
      and lower(trim(l.last_name))=lower(trim(last_nm))
      and public.lead_has_policy_info(l)
    limit 2
  ) candidates
$$;
revoke all on function galaxy_operations.lead_policy_summary(text,text,text) from public,anon,authenticated;

-- Keep the grant, contact reveal, hold and live call predicates intact.
do $patch$
declare r record; def text;
begin
 for r in select * from (values
 ('public.my_lead_bundles()', $a$'pos_policy_age', life.policy_age,$a$,
 $b$'pos_policy_age', life.policy_age,
     'policy_date', cl.policy_date,
     'policy_monthly_premium', coalesce(cl.policy_monthly_premium,cl.policy_annual_premium/12.0),
     'chargeback', case when lower(trim(cl.policy_carrier))='ethos' and nullif(trim(cl.policy_number),'') is not null
       then exists(select 1 from public.carrier_book_chargebacks cb
         where cb.carrier='Ethos' and cb.policy_number=cl.policy_number)
       else false end,$b$),
 ('public.my_lead_detail_raw(uuid)', $a$return jsonb_build_object('source', v.source_kind$a$,
 $b$if v.source_kind='dialer' then
      v_detail := coalesce(galaxy_operations.lead_policy_summary(v.phone10,v.first_name,v.last_name),'{}'::jsonb)
        || jsonb_strip_nulls(coalesce(v_detail,'{}'::jsonb));
    end if;
    return jsonb_build_object('source', v.source_kind$b$),
 ('public.galaxy_my_dialer_lead_card()', $a$select r.address, r.city, r.state, r.zip,$a$,
 $b$select galaxy_operations.lead_policy_summary(r.phone10,r.first_name,r.last_name) as policy_info,
       r.address, r.city, r.state, r.zip,$b$)
 ) t(sig,old_sql,new_sql) loop
  def := pg_get_functiondef(r.sig::regprocedure);
  if strpos(def,r.new_sql)>0 then continue; end if;
  if strpos(def,r.old_sql)=0 then raise exception 'Unexpected policy projection for %',r.sig; end if;
  execute replace(def,r.old_sql,r.new_sql);
 end loop;
end $patch$;
