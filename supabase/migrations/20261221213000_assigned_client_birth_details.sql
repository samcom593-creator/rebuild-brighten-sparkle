-- Keep the existing RPC authorization and hold checks. No public lookup by phone.
create or replace function galaxy_operations.client_birth_details(p_phone text,p_first text,p_last text)
returns jsonb language sql stable set search_path = pg_catalog as $$
  with matches as (
    select c.dob::text dob,c.age from public.client_leads c
    where c.phone_digits=p_phone and lower(trim(c.first_name))=lower(trim(p_first))
      and lower(trim(c.last_name))=lower(trim(p_last))
    union all
    select coalesce(nullif(trim(r.attrs->>'Date Of Birth'),''),nullif(trim(r.attrs->>'DOB'),''),nullif(trim(r.attrs->>'date_of_birth'),'')),r.age
    from public.readymode_leads r where r.phone10=p_phone and lower(trim(r.first_name))=lower(trim(p_first))
      and lower(trim(r.last_name))=lower(trim(p_last))
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'date_of_birth',case when count(distinct dob)=1 then min(dob) end,
    'age',case when count(distinct age)=1 and min(age) between 1 and 120 then min(age) end))
  from matches where p_phone ~ '^[0-9]{10}$' and trim(p_first)<>'' and trim(p_last)<>''
$$;
revoke all on function galaxy_operations.client_birth_details(text,text,text) from public,anon,authenticated;

-- Replace only the projections. Stop on an unexpected definition.
do $patch$
declare r record; def text;
begin
 for r in select * from (values
 ('public.my_lead_detail_raw(uuid)', $a$return jsonb_build_object('source', v.source_kind$a$,
 $b$v_detail := galaxy_operations.client_birth_details(v.phone10,v.first_name,v.last_name)
      || jsonb_strip_nulls(coalesce(v_detail,'{}'::jsonb));
  return jsonb_build_object('source', v.source_kind$b$),
 ('public.my_lead_detail(uuid)', $a$'date_of_birth','street_address'$a$, $b$'age','date_of_birth','street_address'$b$),
 ('public.lead_bundle_export_detail(uuid)', $a$i.email,i.state,i.age,i.quality_tier as grade$a$,
 $b$i.email,i.state,coalesce(i.age,(birth.info->>'age')::int) as age,birth.info->>'date_of_birth' as date_of_birth,i.quality_tier as grade$b$),
 ('public.lead_bundle_export_detail(uuid)', $a$from items i
 )$a$, $b$from items i cross join lateral (select galaxy_operations.client_birth_details(i.phone10,i.first_name,i.last_name) info offset 0) birth
 )$b$),
 ('public.galaxy_my_dialer_lead_card()', $a$r.zip, r.age, r.attrs ->> 'Date Of Birth' as date_of_birth$a$,
 $b$r.zip, coalesce(r.age,(galaxy_operations.client_birth_details(r.phone10,r.first_name,r.last_name)->>'age')::int) as age,
       coalesce(nullif(trim(r.attrs->>'Date Of Birth'),''),galaxy_operations.client_birth_details(r.phone10,r.first_name,r.last_name)->>'date_of_birth') as date_of_birth$b$)
 ) t(sig,old_sql,new_sql) loop
  def := pg_get_functiondef(r.sig::regprocedure);
  if strpos(def,r.new_sql)>0 then continue; end if;
  if strpos(def,r.old_sql)=0 then raise exception 'Unexpected definition for %',r.sig; end if;
  execute replace(def,r.old_sql,r.new_sql);
 end loop;
end $patch$;
