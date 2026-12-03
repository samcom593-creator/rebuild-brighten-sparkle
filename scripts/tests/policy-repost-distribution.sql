-- Run on the isolated Galaxy catalog with the policy protection migrations installed.
-- PGOPTIONS="-c galaxy.fixture=on" psql -v ON_ERROR_STOP=1 -f scripts/tests/policy-repost-distribution.sql
begin;
do $$begin
 if current_setting('galaxy.fixture',true) is distinct from 'on' then
   raise exception 'A disposable fixture database is required.';
 end if;
end$$;

create function pg_temp.verify(ok boolean, fact text) returns void language plpgsql as $$
begin
 if ok is distinct from true then raise exception 'Failed: %',fact; end if;
 raise notice 'Passed: %',fact;
end$$;
do $tests$
declare
  admin_user uuid := gen_random_uuid(); writer_user uuid := gen_random_uuid(); grantee uuid := gen_random_uuid();
  writer uuid := gen_random_uuid(); carrier uuid := gen_random_uuid();
  pack uuid := gen_random_uuid(); peer_pack uuid := gen_random_uuid(); assignment uuid;
  held uuid := gen_random_uuid(); free_item uuid := gen_random_uuid(); free_phone text := '6025550147';
  held_phone text := '6025550148'; policy text := 'DISTFX-648562'; deal_id uuid := gen_random_uuid();
  alias_lead uuid := gen_random_uuid(); alias_item uuid := gen_random_uuid();
  policy_alias_lead uuid := gen_random_uuid(); policy_alias_item uuid := gen_random_uuid();
  alias_pack uuid := gen_random_uuid();
  grant_receipt jsonb; result jsonb;
begin
  insert into auth.users(id) values(admin_user),(writer_user),(grantee);
  insert into public.user_roles(user_id,role) values(admin_user,'admin'),(grantee,'agent');
  insert into public.agents(id,user_id,display_name,status)
    values(writer,writer_user,'Distribution Fixture Writer','active'),(gen_random_uuid(),grantee,'Distribution Fixture Grantee','active');
  insert into public.carriers(id,name,is_active) values(carrier,'Distribution Fixture Carrier',true);
  insert into public.lead_bundles(id,name,format,created_by)
    values(pack,'Existing mixed pack','client_leads',admin_user),(peer_pack,'New assignment','client_leads',admin_user);
  insert into public.lead_bundle_items(id,bundle_id,phone10,first_name,last_name,state,attrs)
    values(held,pack,held_phone,'Protected','Fixture','AZ','{}'),(free_item,pack,free_phone,'Eligible','Fixture','AZ','{}');

  insert into public.lead_bundles(id,name,format,created_by) values(alias_pack,'Legacy changed identities','client_leads',admin_user);
  insert into public.client_leads(id,phone_digits,policy_number,first_name,last_name,state)
    values(alias_lead,held_phone,'DIFFERENT-3366','Prior','Number','AZ'),
          (policy_alias_lead,'6025550141','ANOTHER-8844','Prior','Policy','AZ');
  insert into public.lead_bundle_items(id,bundle_id,lead_id,phone10,first_name,last_name,state,attrs)
    values(alias_item,alias_pack,alias_lead,'6025550142','Old','Number','AZ','{}'),
      (policy_alias_item,alias_pack,policy_alias_lead,'6025550141','Old','Policy','AZ',jsonb_build_object('policy_number',policy));

  perform set_config('request.jwt.claim.sub',admin_user::text,true);
  set local role authenticated;
  perform public.lead_bundle_grant(alias_pack,grantee);
  grant_receipt := public.lead_bundle_grant(pack,grantee,'QA historical pack');
  perform pg_temp.verify(grant_receipt is not null,'authorized old pack grant');
  perform set_config('request.jwt.claim.sub',grantee::text,true);
  perform pg_temp.verify((select count(*)=2 from public.my_lead_bundles() where bundle_id=pack),'both old pack items initially visible');

  reset role;
  perform set_config('request.jwt.claim.sub',writer_user::text,true);
  insert into public.deals(id,agent_id,carrier_id,source,status,policy_number,client_phone,client_first_name,client_last_name,client_dob,posted_at,application_date)
    values(deal_id,writer,carrier,'apex_native','submitted',policy,held_phone,'Protected','Fixture','1978-05-21',now(),current_date);
  perform pg_temp.verify(public.policy_repost_blocked(held_phone,policy),'fresh native deal is protected');

  perform pg_temp.verify(not exists (
    select 1 from pg_proc p where p.oid=any(array[
      'public.my_lead_reveal_phone(uuid)'::regprocedure,
      'public.my_lead_phone_grant(uuid)'::regprocedure,
      'public.my_lead_dial_tap(uuid)'::regprocedure,
      'public.my_lead_detail_raw(uuid)'::regprocedure,
      'public.my_lead_source_history_raw(uuid)'::regprocedure,
      'public.lead_bundle_item_set(uuid,text,text)'::regprocedure,
      'public.lead_bundle_item_log(uuid,text,text,text)'::regprocedure,
      'public.lead_bundle_followup_set(uuid,timestamptz,text)'::regprocedure,
      'public.lead_item_add_recording(uuid,text,jsonb)'::regprocedure
    ]) and (p.prosrc like '%policy_repost_blocked_items%' or p.prosrc not like '%website_lead_book_held%')
  ),'single-card actions screen only the selected lead');
  -- The list reads a snapshot of the book. Actions above and below stay live.
  perform pg_temp.verify(galaxy_operations.refresh_my_leads_book_snapshot() is not null,'list snapshot refreshed after the new sale');
  perform pg_temp.verify((select refreshed_at>now()-interval '15 minutes' and blocked_items>0 from galaxy_operations.my_leads_book_snapshot),'list snapshot is current and holds the protected items');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',grantee::text,true);
  perform pg_temp.verify((select array_agg(item_id)=array[free_item] from public.my_lead_bundles() where bundle_id=pack),'old grant hides newly protected item only');
  perform pg_temp.verify(not exists(select 1 from public.my_lead_bundles() where bundle_id=alias_pack),'old pack excludes both alias identities');
  begin
    perform public.my_lead_detail(alias_item);
    raise exception 'Detail exposed canonical protected phone under stale item';
  exception when invalid_parameter_value then
    perform pg_temp.verify(sqlerrm='That lead is no longer in a live bundle.','stale item details respect the live source phone');
  end;
  begin
    perform public.my_lead_reveal_phone(policy_alias_item);
    raise exception 'Stale protected policy on cached item could reveal the unrelated phone';
  exception when insufficient_privilege then
    perform pg_temp.verify(sqlerrm='This lead is no longer assigned to you.','cached policy number protects an item with a different current source policy');
  end;
  begin
    perform public.my_lead_reveal_phone(held);
    raise exception 'Protected lead phone was revealed';
  exception when insufficient_privilege then
    perform pg_temp.verify(sqlerrm='This lead is no longer assigned to you.','old phone reveal refused by book');
  end;
  -- Direct reveal is also subject to legal calling hours. Verify the surviving
  -- item's grant separately and require a real phone when the window is open.
  if exists (select 1 from public.my_lead_bundles() where item_id=free_item and callable_now) then
    perform pg_temp.verify(public.my_lead_reveal_phone(free_item)->>'phone'=free_phone,'eligible phone can still be revealed');
  end if;

  perform set_config('request.jwt.claim.sub',admin_user::text,true);
  perform pg_temp.verify((select array_agg(phone10)=array[free_phone] from public.lead_bundle_export(pack)),'legacy export contains eligible number only');
  result := public.lead_bundle_export_detail(pack);
  perform pg_temp.verify(jsonb_array_length(result)=1 and result::text like '%'||free_phone||'%' and result::text not like '%'||held_phone||'%','detailed export excludes protected item');
  perform pg_temp.verify(jsonb_array_length(public.lead_bundle_items_manage(pack))=1,'admin pack worklist excludes protected item');
  grant_receipt := public.lead_bundle_grant(pack,writer_user,'New grantee');
  perform pg_temp.verify(grant_receipt is not null,'new mixed-pack grant succeeds');
  perform set_config('request.jwt.claim.sub',writer_user::text,true);
  perform pg_temp.verify((select array_agg(item_id)=array[free_item] from public.my_lead_bundles() where bundle_id=pack),'new grant includes only eligible item');
  perform set_config('request.jwt.claim.sub',admin_user::text,true);
  result := public.lead_bundle_mark_sold(pack,'Fixture buyer',null,null);
  perform pg_temp.verify((result->>'newly_ledgered')::int=1,'selling a mixed pack writes exactly one eligible sale');
  reset role;
  perform pg_temp.verify((select phone10=free_phone from public.lead_resale_ledger where bundle_id=pack)
    and (select status='new' from public.lead_bundle_items where id=held),'protected item stays out of resale ledger and sold status');
  update public.lead_bundle_items set removed_at=now() where id=free_item;
  set local role authenticated;
  begin
    perform public.lead_bundle_grant(pack,admin_user);
    raise exception 'All-held pack received new grant';
  exception when check_violation then
    perform pg_temp.verify(sqlerrm like '%pack%','all-held pack refused a new grant');
  end;
  begin
    perform public.lead_bundle_mark_sold(pack,'Fixture buyer');
    raise exception 'All-held pack was marked sold';
  exception when check_violation then
    perform pg_temp.verify(sqlerrm='This pack has no eligible clients to sell.','sale refused for all-held pack');
  end;
  perform pg_temp.verify(not exists(select 1 from public.v_book_flip_worklist where policy_number=policy),'protected policy hidden in Book Flips');
  begin
    perform public.book_flip_set('Distribution Fixture Carrier',policy,'resold',p_resold_policy_number=>'DISTFX-987432',p_resold_carrier=>'Distribution Fixture Carrier',p_resold_annual_premium=>120);
    raise exception 'Protected Book Flip was marked resold';
  exception when check_violation then
    perform pg_temp.verify(sqlerrm='This policy is protected from reposting.','direct Book Flip resale refused');
  end;

  reset role;
  begin
    update public.lead_bundle_items set bundle_id=peer_pack where id=held;
    raise exception 'Protected item moved into a fresh pack';
  exception when check_violation then
    perform pg_temp.verify(sqlerrm='This client is protected from lead assignment.','moving existing protected item refused');
  end;
  update public.lead_bundle_items set removed_at=now() where id=held;
  begin
    insert into public.lead_bundle_items(bundle_id,phone10,first_name,last_name,state,attrs)
      values(peer_pack,held_phone,'Protected','Fixture','AZ','{}');
    raise exception 'Protected client entered a fresh pack';
  exception when check_violation then
    perform pg_temp.verify(sqlerrm='This client is protected from lead assignment.','adding protected client to fresh pack refused');
  end;

  -- Use real sell/drop candidates, including a stale snapshot with the protected row still present.
  insert into public.mat_lead_pool(rid,source,phone10,first_name,last_name,state,tier,flags,lead_age_days,under_9mo)
    values(-90001,'marketing',held_phone,'Protected','Fixture','AZ','A','{}',30,false),
      (-90002,'marketing','6025550146','Fresh','Fixture','AZ','A','{}',30,false);
  insert into public.mat_lead_pool_slim(rid,source,phone10,state,tier,lead_age_days,under_9mo,flag_true_dnc,current_client,needs_review)
    select rid,source,phone10,state,tier,lead_age_days,false,false,false,false from public.mat_lead_pool where rid in (-90001,-90002);
  set local role authenticated;
  result := public.lead_pool_assign('marketing','{}',2,grantee,'Current allocation');
  assignment := (result->>'bundle_id')::uuid;
  perform pg_temp.verify((result->>'items')::integer=1 and assignment is not null,'real allocator assigned eligible row from stale mixed snapshot');
  perform pg_temp.verify((select array_agg(phone10)=array['6025550146'] from public.lead_bundle_export(assignment)),'new pack export identifies eligible lead only');
  result := public.lead_move_unworked(grantee,writer_user,100,false);
  perform pg_temp.verify((result->>'moved')::int=1,'Move unworked transfers eligible leads alongside protected old grants');
  perform set_config('request.jwt.claim.sub',writer_user::text,true);
  perform pg_temp.verify(exists(select 1 from public.my_lead_bundles() where first_name='Fresh')
    and not exists(select 1 from public.my_lead_bundles() where item_id in (alias_item,policy_alias_item)),
    'recipient sees only the eligible transfer');
  perform set_config('request.jwt.claim.sub',admin_user::text,true);
  -- The ordinary Book Flips reader and workflow must also work on a permitted chargeback.
  reset role;
  update public.deals set chargeback_status='chargeback' where id=deal_id;
  update public.deals set chargeback_at=now()-interval '168 hours' where id=deal_id;
  set local role authenticated;
  perform pg_temp.verify(exists(select 1 from public.v_book_flip_worklist where policy_number=policy),'eligible chargeback visible in Book Flips at 168 hours');
  result := public.book_flip_set('Distribution Fixture Carrier',policy,'resold',p_resold_policy_number=>'DISTFX-987432',p_resold_carrier=>'Distribution Fixture Carrier',p_resold_annual_premium=>120);
  perform pg_temp.verify(result is not null,'eligible chargeback can be marked resold');
  reset role;
  perform pg_temp.verify(exists(select 1 from public.book_flip_events where policy_number=policy and to_status='resold'),'resale work receipt persisted');
end
$tests$;
rollback;
