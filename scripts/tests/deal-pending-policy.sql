-- On a disposable schema with isolated provider delivery:
-- PGOPTIONS="-c galaxy.fixture=on" psql -v ON_ERROR_STOP=1 -f scripts/tests/deal-pending-policy.sql
begin;
do $fixture$
declare
  writer uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  carrier uuid := gen_random_uuid();
  key uuid := gen_random_uuid();
  payload jsonb;
  deal uuid;
  receipt jsonb;
  pending public.deal_pending_policies;
  num text := 'FX-PEND-9874';
  phone text := '6025550159';
begin
  if current_setting('galaxy.fixture',true) is distinct from 'on' then raise exception 'Disposable fixture database required'; end if;

  insert into public.agents(id,user_id,display_name,status) values (writer,actor,'Pending Fixture Writer','active');
  insert into public.carriers(id,name,is_active) values (carrier,'Pending Fixture Carrier',true);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  payload := jsonb_build_object('clientFirstName','Pending','clientLastName','Fixture','clientDob','1980-02-10',
    'clientPhone',phone,'carrierId',carrier,'product','Fixture plan','applicationDate',(current_date-42)::text,
    'premiumMode','monthly','modalPremium',10,'faceAmount',50000,'policyNumber','','policyNumberPending',true);
  -- Since 2026-12-08 a deal cannot be posted without a number. The hold and the completion flow
  -- below still serve the deals that were posted pending before that, so build one the old way.
  if exists(select 1 from pg_trigger where tgrelid='public.deals'::regclass and tgname='trg_require_deal_policy_number') then
    begin
      perform public.submit_apex_deal(gen_random_uuid(),payload,writer);
      raise exception 'Posted a deal without a policy number' using errcode='P0004';
    exception when sqlstate '22023' then
      if sqlerrm not like 'A policy or application number is required%' then raise; end if;
    end;
    alter table public.deals disable trigger trg_require_deal_policy_number;
  end if;
  receipt := public.submit_apex_deal(key,payload,writer);
  deal := (receipt->>'dealId')::uuid;
  if receipt->>'status' <> 'submitted' or receipt->>'downstreamState' <> 'queued' or deal is null then
    raise exception 'Expected a submitted receipt with queued delivery, got %',receipt;
  end if;
  if (public.submit_apex_deal(key,payload,writer)->>'dealId')::uuid is distinct from deal then
    raise exception 'Retry lost the accepted deal';
  end if;
  select * into strict pending from public.deal_pending_policies where deal_id=deal;
  if pending.release_at <> now()+interval '168 hours' or
     not exists(select 1 from public.my_pending_policy_numbers() p where p.deal_id=deal) then
    raise exception 'Missing scoped pending timer';
  end if;
  if not exists(select 1 from public.outbox_events o where o.aggregate_id=deal) then
    raise exception 'Pending submission lost downstream delivery';
  end if;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists(select 1 from public.my_pending_policy_numbers() p where p.deal_id=deal) then
    raise exception 'Pending row visible outside writing scope';
  end if;
  begin
    perform public.complete_pending_policy_number(deal,num);
    raise exception 'Unrelated user completed a pending record';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  update public.deal_pending_policies set pending_since=now()-interval '168 hours'+interval '1 second',
    release_at=now()+interval '1 second' where deal_id=deal;
  perform public.release_due_pending_policies();
  if exists(select 1 from public.client_leads l where l.phone_digits=phone) then
    raise exception 'POS released before seven full days';
  end if;
  update public.deal_pending_policies set pending_since=now()-interval '168 hours',release_at=now() where deal_id=deal;
  perform public.release_due_pending_policies();
  select * into strict pending from public.deal_pending_policies where deal_id=deal;
  if pending.released_at is null or pending.lead_id is null then raise exception 'Missing linked POS receipt'; end if;
  perform public.release_due_pending_policies();
  if (select count(*) from public.client_leads where phone_digits=phone)<>1
     or (select lead_id from public.deal_pending_policies where deal_id=deal)<>pending.lead_id then
    raise exception 'Worker retry created duplicate leads';
  end if;
  if not exists(select 1 from public.lead_pool_preview_candidates('marketing','{"require_flags":["pos_inventory"]}') p
    where p.phone10=phone and not(p.current_client or p.true_dnc or p.needs_review or p.in_bundle or p.already_sold)) then
    raise exception 'Expired POS missing from normal preview before nightly snapshot';
  end if;
  insert into public.lead_contact_dnc(phone10,recorded_source) values(phone,'fixture');
  if exists(select 1 from public.lead_pool_preview_candidates('marketing','{"require_flags":["pos_inventory"]}') p
    where p.phone10=phone and not p.true_dnc) then raise exception 'Release bypassed DNC'; end if;
  receipt := public.complete_pending_policy_number(deal,num);
  if receipt is distinct from jsonb_build_object('dealId',deal,'policyNumber',num)
    or receipt is distinct from public.complete_pending_policy_number(deal,num)
    or exists(select 1 from public.my_pending_policy_numbers() p where p.deal_id=deal)
    or not exists(select 1 from public.v_dialer_client_suppression s where s.phone10=phone and s.verdict='suppress') then
    raise exception 'Late correction did not restore protection on the original sale';
  end if;

  -- A second application is completed while still inside its hold.
  phone := '6025550161';
  receipt := public.submit_apex_deal(gen_random_uuid(),payload||jsonb_build_object(
    'clientPhone',phone,'clientLastName','Early','clientDob','1981-04-01'),writer);
  deal := (receipt->>'dealId')::uuid;
  perform public.complete_pending_policy_number(deal,'FX-EARLY-9875');
  update public.deal_pending_policies set pending_since=now()-interval '168 hours',release_at=now() where deal_id=deal;
  perform public.release_due_pending_policies();
  if exists(select 1 from public.client_leads where phone_digits=phone) then raise exception 'Completed deal recycled'; end if;
  -- A contact stop recorded during the seven-day hold wins at the deadline.
  phone := '6025550163';
  receipt := public.submit_apex_deal(gen_random_uuid(),payload||jsonb_build_object(
    'clientPhone',phone,'clientLastName','Stopped','clientDob','1982-04-01'),writer);
  deal := (receipt->>'dealId')::uuid;
  insert into public.lead_contact_dnc(phone10,recorded_source) values(phone,'fixture');
  update public.deal_pending_policies set pending_since=now()-interval '168 hours',release_at=now() where deal_id=deal;
  perform public.release_due_pending_policies();
  if exists(select 1 from public.client_leads where phone_digits=phone)
     or exists(select 1 from public.deal_pending_policies where deal_id=deal and released_at is not null)
     or not public.policy_repost_blocked(phone) then raise exception 'Stopped pending contact was released'; end if;

  -- If the deal is explicitly charged back while still unnumbered, its work
  -- clock has priority over the pending clock.
  phone := '6025550164';
  receipt := public.submit_apex_deal(gen_random_uuid(),payload||jsonb_build_object(
    'clientPhone',phone,'clientLastName','Chargeback','clientDob','1983-04-01'),writer);
  deal := (receipt->>'dealId')::uuid;
  update public.deals set status='chargeback',chargeback_at=now()-interval '1 hour' where id=deal;
  update public.deal_pending_policies set pending_since=now()-interval '168 hours',release_at=now() where deal_id=deal;
  perform public.release_due_pending_policies();
  if exists(select 1 from public.client_leads where phone_digits=phone)
     or exists(select 1 from public.deal_pending_policies where deal_id=deal and released_at is not null)
     then raise exception 'Recent chargeback released through pending clock'; end if;
end
$fixture$;
rollback;
