do $$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); v uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); deal uuid; installation uuid:=gen_random_uuid(); n int;
begin
 insert into agents(id,user_id,status) values(a,u,'active'),(b,v,'active');
 insert into carriers values(c,'Ethos'),(other,'Other');
 insert into agentlink_contracts values(a,c,'active'),(b,other,'submitted');
 insert into dialer_agent_logins values(u,true,'writer','fixture',array['GXTEST'],null,false,null,null),
 (v,true,'assist','fixture',array['GXTEST'],null,false,null,null);
 perform set_config('test.uid',v::text,true);
 assert (public.galaxy_my_dialer_session()->>'referral_only')::boolean;
 begin insert into deals(agent_id,carrier_id,status,posted_at) values(b,c,'submitted',now()); raise exception 'uncontracted accepted'; exception when insufficient_privilege then null; end;
 begin insert into deals(agent_id,carrier_id,status,posted_at) values(a,c,'submitted',now()); raise exception 'cross-agent accepted'; exception when insufficient_privilege then null; end;
 perform set_config('test.uid',u::text,true);
 assert not (public.galaxy_my_dialer_session()->>'referral_only')::boolean;
 begin insert into deals(agent_id,carrier_id,status,posted_at) values(a,other,'submitted',now()); raise exception 'wrong carrier accepted'; exception when insufficient_privilege then null; end;
 begin insert into deals(agent_id,carrier_id,status,posted_at,submitted_by_user_id) values(a,c,'submitted',now(),v); raise exception 'wrong submitter accepted'; exception when insufficient_privilege then null; end;
 insert into deals(agent_id,carrier_id,status,posted_at,policy_number) values(a,c,'submitted',now(),'POL1') returning id into deal;
 assert (select submitted_by_user_id=u and contract_writer_agent_id=a from deals where id=deal);
 begin update deals set submitted_by_user_id=v where id=deal; raise exception 'reassignment accepted'; exception when insufficient_privilege then null; end;
 insert into pipeline_flip_referrals values(deal,b,a,100,null);
 perform set_config('test.uid',v::text,true);
 assert public.galaxy_money_board()->'recent'->0->>'state'='pending';
 assert public.galaxy_money_board()->'rows'->0->>1='referral_pending';
 update pipeline_flip_referrals set paid_out_at=now() where deal_id=deal;
 assert public.galaxy_money_board()->'recent'->0->>'state'='paid';
 assert public.galaxy_money_board()->'rows'->0->>1='referral';
 -- The public submission RPC refuses a referral-only poster before resolving any shared policy.
 begin perform public.submit_apex_deal(gen_random_uuid(),jsonb_build_object('carrierId',c,'splitPartnerAgentId',a,'splitUsePartnerPortal',true),null);
 raise exception 'uncontracted public RPC accepted'; exception when insufficient_privilege then null; end;
 perform set_config('test.uid',u::text,true);
 insert into messaging_workspace_installations values(installation,'active','production','slack');
 insert into messaging_identity_links values(a,installation,'verified','U123456789'),(b,installation,'verified','U223456789');
 insert into carrier_book_policies values(deal,a,'active','Ethos','POL1','POL1');
 insert into carrier_book_status_events(carrier,policy_key,from_bucket,to_bucket) values('Ethos','POL1','pending','active');
 assert (select count(*)=1 from outbox_events where event_type='deal.policy_issued');
 assert private_deal_slack_recipient(deal,'deal.policy_issued',installation)='U123456789';
 assert private_deal_slack_recipient(deal,'deal.commission_paid',installation) is null;
 insert into commission_ledger(deal_id,agent_id,status,amount) values(deal,a,'pending',90);
 assert (select count(*)=0 from outbox_events where event_type='deal.commission_paid');
 update commission_ledger set status='paid',actual_paid_date=current_date where deal_id=deal;
 update commission_ledger set amount=91 where deal_id=deal;
 assert (select count(*)=1 from outbox_events where event_type='deal.commission_paid');
 assert private_deal_slack_recipient(deal,'deal.commission_paid',installation)='U123456789';
 update agentlink_contracts set status='revoked' where agent_id=a;
 assert private_deal_slack_recipient(deal,'deal.commission_paid',installation) is null;
 update agentlink_contracts set status='active' where agent_id=a;
 insert into carrier_book_policies values(null,b,'active','Ethos','FOREIGN1','FOREIGN1');
 begin insert into deals(agent_id,carrier_id,status,posted_at,policy_number) values(a,c,'submitted',now(),'FOREIGN1'); raise exception 'foreign code accepted'; exception when insufficient_privilege then null; end;
 perform set_config('test.uid',v::text,true);
 perform set_config('galaxy.disclosed_contract_writer',a::text,true);
 begin insert into deals(agent_id,carrier_id,status,posted_at) values(b,c,'submitted',now()); raise exception 'uncontracted submitter accepted via partner'; exception when insufficient_privilege then null; end;
 insert into agentlink_contracts values(b,c,'active');
 insert into deals(agent_id,carrier_id,status,posted_at) values(b,c,'submitted',now()) returning id into deal;
 assert (select contract_writer_agent_id=a and submitted_by_user_id=v from deals where id=deal);
 assert private_deal_slack_recipient(deal,'deal.commission_paid',installation) is null;
end $$;
