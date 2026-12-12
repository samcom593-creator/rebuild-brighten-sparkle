-- Disposable catalog with synthetic inventory snapshots. All changes roll back.
begin;
do $fixture$
declare
  admin_id uuid:=gen_random_uuid(); grantee uuid:=gen_random_uuid(); writer uuid:=gen_random_uuid();
  sale uuid:=gen_random_uuid(); lead uuid:=gen_random_uuid(); carrier uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  phone text:='6025550184'; pn text:='AP-CB-89657'; receipt jsonb; item uuid;
begin
  if current_setting('galaxy.fixture',true) is distinct from 'on' then raise exception 'Disposable fixture database required'; end if;
  insert into auth.users(id) values(admin_id),(grantee);
  insert into public.agents(id,user_id,status,display_name) values(writer,admin_id,'active','Book Writer'),
    (gen_random_uuid(),grantee,'active','Pack Owner'),(outsider,null,'inactive','Retired Owner');
  insert into public.carriers(id,name) values(carrier,'Ethos');
  insert into public.user_roles(user_id,role) values(admin_id,'admin');
  insert into public.client_leads(id,source_file,first_name,last_name,dob,phone_digits,raw)
    values(lead,'Fixture POS','Inventory','Fixture','1975-09-01',phone,'{"source_type":"pos"}');
  insert into public.deals(id,source,status,agent_id,client_first_name,client_last_name,client_phone,client_dob,
                          carrier_id,policy_number,posted_at)
    values(sale,'apex','submitted',writer,'Inventory','Fixture',phone,'1975-09-01',carrier,'84561937',now()-interval '6 months');
  insert into public.ethos_book_policies(id,owner_agent_id,client_phone,client_first_name,client_last_name,policy_number,raw_status)
    values(gen_random_uuid(),writer,phone,'Inventory','Fixture','84561937','In Force');
  insert into public.mat_lead_pool(rid,source,lead_id,phone10,first_name,last_name,state,tier,flags,lead_age_days,under_9mo,dnc)
    values(772,'marketing',lead,phone,'Inventory','Fixture','AZ','D','{"pos_inventory":true,"current_client":true,"true_dnc":false}',40,true,false);
  insert into public.mat_lead_pool_slim(rid,source,phone10,state,tier,lead_age_days,under_9mo,flag_true_dnc,current_client,needs_review)
    values(772,'marketing',phone,'AZ','D',40,true,false,true,false);
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  update public.deals set status='charged_back' where id=sale;
  if exists(select 1 from public.released_book_phones r where r.phone10=phone)
     then raise exception 'Fresh chargeback released'; end if;
  update public.deals set chargeback_at=now()-interval '168 hours' where id=sale;
  if exists(select 1 from public.v_leads_sold_already where lead_id=lead)
    or exists(select 1 from public.v_dialer_client_suppression s where s.phone10=phone and s.verdict='suppress')
    or not exists(select 1 from public.lead_pool_preview_candidates('marketing','{}') p
                  where p.phone10=phone and p.current_client=false)
    then raise exception 'Idle native chargeback and its exact Ethos mirror still suppress POS'; end if;

  -- Unrelated source row is outside the active-agent matcher yet remains a
  -- current client under the independent original dialer suppression rule.
  insert into public.ethos_book_policies(id,owner_agent_id,client_phone,policy_number,raw_status)
    values(gen_random_uuid(),outsider,phone,'85127465','Issued');
  if exists(select 1 from public.released_book_phones r where r.phone10=phone)
    or not exists(select 1 from public.v_dialer_client_suppression s where s.phone10=phone and s.verdict='suppress')
    then raise exception 'Independent coverage was exposed'; end if;
  delete from public.ethos_book_policies where policy_number='85127465' and owner_agent_id=outsider;
  receipt:=public.lead_pool_assign('marketing','{"require_flags":["pos_inventory"]}',1,grantee,'Chargeback fixture');
  select i.id into strict item from public.lead_bundle_items i where i.bundle_id=(receipt->>'bundle_id')::uuid and i.phone10=phone;
  perform set_config('request.jwt.claim.sub',grantee::text,true);
  if not exists(select 1 from public.my_lead_bundles() r where r.item_id=item and not coalesce((r.attrs->>'current_client')::boolean,false))
    then raise exception 'Assigned idle chargeback is blocked by stale My Leads flags'; end if;
  insert into public.client_service_cases(id,deal_id,owner_user_id,evidence,evidence_at,source,intent)
    values(gen_random_uuid(),sale,admin_id,'Original writer completed a follow-up call',now(),'deal','policy');
  if exists(select 1 from public.released_book_phones r where r.phone10=phone)
    or exists(select 1 from public.my_lead_phone_grant(item))
    or not exists(select 1 from public.v_leads_sold_already where lead_id=lead)
    then raise exception 'New work did not immediately re-protect old pack and suppression'; end if;
end;
$fixture$;
rollback;
