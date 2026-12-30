-- Disposable schema with synthetic data only. Every assertion rolls back together.
begin;
do $$
declare
  writer uuid := gen_random_uuid(); other_writer uuid := gen_random_uuid(); retired uuid := gen_random_uuid();
  sale uuid := gen_random_uuid(); pending_sale uuid := gen_random_uuid(); carrier uuid := gen_random_uuid();
  phone text := '6025550141'; pn text := 'FEX-704836';
begin
  insert into public.agents(id,status,display_name) values
    (writer,'active','Fixture Writer'),(other_writer,'active','Fixture Partner'),(retired,'inactive','Fixture Retired');
  insert into public.carriers(id,name) values(carrier,'Fixture Life');
  insert into public.deals(id,source,status,agent_id,client_phone,client_dob,client_first_name,client_last_name,policy_number,carrier_id,posted_at)
    values(sale,'apex','submitted',writer,phone,'1970-11-12','Fixture','Insured',pn,carrier,now()-interval '40 days');

  if not public.policy_repost_blocked('1 (602) 555-0141')
    or not public.policy_repost_blocked(null,' fex704836 ')
    or not public.policy_repost_blocked(null,null,'Fixture Insured','1970-11-12')
    or public.policy_repost_blocked(null,null,'Fixture Insured',null)
    then raise exception 'Incorrect identity matching'; end if;

  begin
    insert into public.deals(id,source,status,agent_id,client_phone,policy_number)
      values(gen_random_uuid(),'apex','submitted',other_writer,phone,'DIFFERENT-789');
    raise exception 'Repost succeeded' using errcode='P0004';
  exception when sqlstate 'P0001' then
    if sqlerrm not like 'This client or policy belongs%' then raise; end if;
  end;

  update public.deals set status='lapsed',status_updated_at=now()-interval '30 days' where id=sale;
  if not public.policy_repost_blocked(phone) then raise exception 'Lapse released a protected client'; end if;
  update public.deals set status='charged_back' where id=sale;
  if not public.policy_repost_blocked(phone) then raise exception 'New chargeback did not get a fresh hold'; end if;
  update public.deals set chargeback_at=now()-interval '168 hours'+interval '1 microsecond' where id=sale;
  if not public.policy_repost_blocked(phone) then raise exception 'Released before the exact seven-day boundary'; end if;
  update public.deals set chargeback_at=now()-interval '168 hours' where id=sale;
  if public.policy_repost_blocked(phone) then raise exception 'Seven-day boundary still held'; end if;

  insert into public.client_service_cases(id,deal_id,owner_user_id,evidence,evidence_at,source,intent)
    values(gen_random_uuid(),sale,gen_random_uuid(),'Confirmed follow-up call',now()-interval '1 day','deal','policy');
  if not public.policy_repost_blocked(phone) then raise exception 'Service evidence did not restart the hold'; end if;
  update public.client_service_cases set evidence_at=now()-interval '168 hours',updated_at=now() where deal_id=sale;
  if public.policy_repost_blocked(phone) then raise exception 'Administrative timestamp reset the work clock'; end if;

  insert into public.agentlink_book(deal_key,agent_id,carrier,policy_number,status)
    values('fixture-mirror',writer,'Fixture Life','FEX704836','Sold / Approved');
  if public.policy_repost_blocked(null,pn) then raise exception 'Mirror hid verified chargeback evidence'; end if;
  insert into public.readymode_dialer_calls(id,lead_phone10,call_started_at) values(gen_random_uuid(),phone,now()-interval '10 minutes');
  if not public.policy_repost_blocked(null,pn) then raise exception 'Recent dial did not protect original policy'; end if;

  insert into public.carrier_book_policies(carrier,policy_key,policy_number,agent_id,status_bucket)
    values('Fixture Life','carrier81599','Carrier-81599',other_writer,'active');
  insert into public.client_leads(id,phone_digits,policy_number) values(gen_random_uuid(),'4805550192','CARRIER81599');
  if not exists(select 1 from public.policy_repost_blocked_phones where phone10='4805550192') then
    raise exception 'Changed-phone POS row exposed protected carrier policy'; end if;
  begin
    update public.deals set policy_number='Carrier-81599' where id=sale;
    raise exception 'Took a policy from another book' using errcode='P0004';
  exception when sqlstate 'P0001' then
    if sqlerrm not like 'This policy number is protected%' then raise; end if;
  end;
  -- A deal posted pending before 2026-12-08, when a number became required on every post.
  if exists(select 1 from pg_trigger where tgrelid='public.deals'::regclass and tgname='trg_require_deal_policy_number') then
    alter table public.deals disable trigger trg_require_deal_policy_number;
  end if;
  insert into public.deals(id,source,status,agent_id,policy_number,client_phone,client_first_name,client_last_name,posted_at)
    values(pending_sale,'apex','submitted',retired,'','6235550125','Pending','Fixture',now());
  insert into public.deal_pending_policies(deal_id) values(pending_sale) on conflict do nothing;
  if not public.policy_repost_blocked('6235550125') then raise exception 'Inactive owner bypassed pending hold'; end if;
  update public.deal_pending_policies set pending_since=now()-interval '168 hours',release_at=now() where deal_id=pending_sale;
  if not public.policy_repost_blocked('6235550125') then raise exception 'Pending hold lost before worker receipt'; end if;
  if public.policy_repost_blocked('6235550125',null,null,null,pending_sale) then raise exception 'Worker could not check other holds'; end if;
  update public.deal_pending_policies set released_at=now(),lead_id=(select id from public.client_leads where phone_digits='4805550192')
    where deal_id=pending_sale;
  if public.policy_repost_blocked('6235550125') then raise exception 'Released pending deal protected itself'; end if;
  update public.agents set status='inactive' where id=writer;
  if public.policy_repost_blocked(phone) then raise exception 'Departed sole writer kept the book protected'; end if;
  insert into public.deal_comp_splits(deal_id,posting_agent_id,partner_agent_id,used_partner_portal)
    values(sale,writer,other_writer,true);
  if not public.policy_repost_blocked(phone) then raise exception 'Active split participant lost book protection'; end if;

  if has_function_privilege('authenticated','public.policy_repost_blocked(text,text,text,date,uuid)','execute')
     or has_table_privilege('authenticated','public.policy_repost_holds','select') then
    raise exception 'Private book lookup exposed to ordinary agent'; end if;
end $$;
rollback;
