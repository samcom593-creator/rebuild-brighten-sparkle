-- Run against a disposable Galaxy catalog with the lead-assignment policy guard installed.
begin;
do $$begin
  if current_setting('galaxy.fixture',true) is distinct from 'on' then
    raise exception 'This test requires a disposable Galaxy fixture.';
  end if;
end$$;

create function pg_temp.expect_guard_denial(test_name text, statement text) returns void
language plpgsql as $$
begin
  execute statement;
  raise exception '% allowed a protected assignment',test_name;
exception when check_violation then
  if sqlerrm <> 'This client is protected from lead assignment.' then raise; end if;
  raise notice 'Passed: %',test_name;
end $$;

do $tests$
declare
  manager uuid := gen_random_uuid(); producer uuid := gen_random_uuid(); carrier uuid := gen_random_uuid();
  pack uuid := gen_random_uuid(); alternate uuid := gen_random_uuid(); first_item uuid := gen_random_uuid();
  old_source uuid := gen_random_uuid(); policy_source uuid := gen_random_uuid();
  name_source uuid := gen_random_uuid(); old_alias uuid := gen_random_uuid();
  held_phone text := '6025550421'; held_policy text := 'GRD426813';
begin
  insert into auth.users(id) values(manager);
  insert into public.agents(id,user_id,display_name,status) values(producer,manager,'Guard Fixture Producer','active');
  insert into public.carriers(id,name,is_active) values(carrier,'Guard Fixture Carrier',true);
  insert into public.lead_bundles(id,name,format,created_by) values
    (pack,'Guard fixture','client_leads',manager),(alternate,'Guard fixture destination','client_leads',manager);
  perform set_config('request.jwt.claim.sub',manager::text,true);
  insert into public.deals(id,agent_id,carrier_id,source,status,policy_number,client_phone,client_first_name,client_last_name,client_dob,posted_at,application_date)
    values(gen_random_uuid(),producer,carrier,'apex_native','submitted',held_policy,held_phone,'Aspen','Fixture','1978-05-21',now(),current_date);
  insert into public.client_leads(id,phone_digits,first_name,last_name,dob,policy_number) values
    (old_source,held_phone,'Different','Person',null,null),
    (policy_source,'6025550423','Different','Insured',null,held_policy),
    (name_source,'6025550424','Aspen','Fixture','1978-05-21',null),
    (old_alias,'6025550425','Other','Person','1978-05-21',null);

  perform pg_temp.expect_guard_denial('direct book phone',
    format('insert into public.lead_bundle_items(bundle_id,phone10) values (%L,%L)',pack,held_phone));
  perform pg_temp.expect_guard_denial('previous phone on card',
    format('insert into public.lead_bundle_items(bundle_id,phone10,attrs) values (%L,%L,%L)',pack,'6025550422',jsonb_build_object('replaced_phone10',held_phone)));
  perform pg_temp.expect_guard_denial('source phone despite a different card phone',
    format('insert into public.lead_bundle_items(bundle_id,lead_id,phone10) values (%L,%L,%L)',pack,old_source,'6025550422'));
  perform pg_temp.expect_guard_denial('source policy despite a different card phone',
    format('insert into public.lead_bundle_items(bundle_id,lead_id,phone10) values (%L,%L,%L)',pack,policy_source,'6025550422'));
  perform pg_temp.expect_guard_denial('policy stored on the card',
    format('insert into public.lead_bundle_items(bundle_id,phone10,attrs) values (%L,%L,%L)',pack,'6025550422',jsonb_build_object('policy_number',held_policy)));
  perform pg_temp.expect_guard_denial('card name and source date of birth',
    format('insert into public.lead_bundle_items(bundle_id,lead_id,phone10,first_name,last_name) values (%L,%L,%L,%L,%L)',pack,old_alias,'6025550422','Aspen','Fixture'));
  perform pg_temp.expect_guard_denial('phone-only dialer card linked by policy',
    format('insert into public.lead_bundle_items(bundle_id,phone10) values (%L,%L)',pack,'6025550423'));
  perform pg_temp.expect_guard_denial('previous phone linked by source name and DOB',
    format('insert into public.lead_bundle_items(bundle_id,phone10,attrs) values (%L,%L,%L)',pack,'6025550422',jsonb_build_object('replaced_phone10','6025550424')));
  perform pg_temp.expect_guard_denial('one protected row rolls back the entire insert',
    format('insert into public.lead_bundle_items(bundle_id,phone10) values (%L,%L),(%L,%L)',pack,'6025550428',pack,held_phone));
  if exists(select 1 from public.lead_bundle_items where bundle_id=pack) then raise exception 'Failed pack inserted some leads'; end if;

  insert into public.lead_bundle_items(id,bundle_id,lead_id,phone10,first_name,last_name)
    values(first_item,pack,old_alias,'6025550425','Other','Person');
  update public.lead_bundle_items set status='callback' where id=first_item;
  perform pg_temp.expect_guard_denial('changing the identity of an existing card',
    format('update public.lead_bundle_items set attrs=%L where id=%L',jsonb_build_object('policy_number',held_policy),first_item));
  update public.lead_bundle_items set bundle_id=alternate where id=first_item;
  if not exists(select 1 from public.lead_bundle_items where id=first_item and bundle_id=alternate and status='callback') then
    raise exception 'Eligible card with a shared birth date failed to transfer';
  end if;
  update public.lead_bundle_items set removed_at=now() where id=first_item;
  update public.lead_bundle_items set phone10=held_phone where id=first_item;
  perform pg_temp.expect_guard_denial('reopening a historical card with a protected number',
    format('update public.lead_bundle_items set removed_at=null where id=%L',first_item));
  raise notice 'Passed: distinct insured with matching DOB, ordinary work, eligible transfer and historical removal';

  -- An entry still exists after its owner leaves. The live decision must
  -- allow a release even when the inexpensive identity lookup found a match.
  update public.agents set is_inactive=true where id=producer;
  insert into public.lead_bundle_items(bundle_id,phone10) values(pack,held_phone);
  if not exists(select 1 from public.lead_bundle_items where bundle_id=pack and phone10=held_phone and removed_at is null) then
    raise exception 'Released book entry was denied despite its inactive owner';
  end if;
  raise notice 'Passed: a matching source entry can be released by the canonical policy decision';
end $tests$;
rollback;
