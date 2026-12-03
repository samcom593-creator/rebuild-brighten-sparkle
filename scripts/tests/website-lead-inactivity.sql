-- Exercise only in a disposable database, with the migration installed.
begin;
do $$
declare
  idle uuid := gen_random_uuid(); working uuid := gen_random_uuid(); fresh uuid := gen_random_uuid();
  pack uuid := gen_random_uuid(); shared uuid := gen_random_uuid(); topup uuid := gen_random_uuid();
  newer uuid := gen_random_uuid(); prospect uuid := gen_random_uuid(); callback_item uuid := gen_random_uuid();
  shared_item uuid := gen_random_uuid(); dnc_item uuid := gen_random_uuid();
  declined uuid := gen_random_uuid(); pipeline_item uuid := gen_random_uuid(); cutoff timestamptz;
begin
  if current_setting('galaxy.fixture',true) is distinct from 'on' then raise exception 'Disposable fixture required'; end if;
  insert into auth.users(id) values(idle),(working),(fresh);
  insert into public.lead_bundles(id,name,format) values(pack,'Idle','client_leads'),(shared,'Shared','client_leads'),
    (topup,'Top-up','client_leads'),(newer,'New','client_leads');
  insert into public.lead_bundle_items(id,bundle_id,phone10,status) values
    (prospect,pack,'6025550110','new'),(callback_item,pack,'6025550111','callback'),
    (declined,pack,'6025550117','not_interested'),(dnc_item,pack,'6025550115','do_not_call'),(pipeline_item,pack,'6025550116','new'),
    (shared_item,shared,'6025550112','new'),(gen_random_uuid(),topup,'6025550113','new'),(gen_random_uuid(),newer,'6025550114','new');
  insert into public.lead_bundle_grants(user_id,bundle_id,granted_at) values
    (idle,pack,now()-interval '48 hours'),(idle,shared,now()-interval '48 hours'),
    (working,shared,now()-interval '72 hours'),(idle,topup,now()),(fresh,newer,now()-interval '47 hours 59 minutes');

  insert into public.lead_bundle_events(bundle_id,item_id,user_id,actor,action,detail,at) values
    (shared,shared_item,working,working,'dial_tap','{}',now()-interval '1 hour'),
    (pack,prospect,idle,idle,'status','{"status":"new"}',now()),
    (pack,prospect,idle,idle,'followup','{}',now()),
    (pack,pipeline_item,working,working,'to_pipeline','{}',now()-interval '3 days');
  select reclaim_at into cutoff from galaxy_operations.website_lead_inactivity where user_id=idle;
  if cutoff is distinct from now() then raise exception 'A new pack, empty update, or another holder reset the clock'; end if;
  if exists(select 1 from galaxy_operations.website_lead_inactivity where user_id in(working,fresh) and reclaim_at<=now()) then
    raise exception 'Recent activity or first assignment grace ignored'; end if;
  if pg_get_functiondef('public.fn_morning_lead_candidates()'::regprocedure) not like '%galaxy_operations.website_lead_inactivity%'
    or pg_get_functiondef('public.fn_starter_pack_candidates()'::regprocedure) not like '%galaxy_operations.website_lead_inactivity%' then
    raise exception 'Both automatic routes must gate before the sweep'; end if;

  perform galaxy_operations.reclaim_inactive_website_leads();
  if not exists(select 1 from public.lead_agent_holds where user_id=idle and lifted_at is null)
    or exists(select 1 from public.lead_bundle_grants where user_id=idle and revoked_at is null)
    then raise exception 'An inactive holder retained assignments or automatic eligibility'; end if;
  if not exists(select 1 from public.lead_bundle_items where id=prospect and removed_at is not null)
    or not exists(select 1 from public.lead_bundle_items where id=callback_item and removed_at is null)
    or (select count(*) from public.lead_bundle_items where id in(dnc_item,pipeline_item,declined) and removed_at is null)<>3
    or not exists(select 1 from public.lead_bundle_items where id=shared_item and removed_at is null)
    or not exists(select 1 from public.lead_bundle_grants where user_id=working and revoked_at is null)
    then raise exception 'Incorrect return, decline or callback retention, or shared grant'; end if;
  if not exists(select 1 from public.lead_bundles where id=topup and archived_at is not null)
    or exists(select 1 from public.lead_bundles where id in(shared,pack) and archived_at is not null)
    then raise exception 'Incorrect archive decision'; end if;
  perform set_config('request.jwt.claim.sub',idle::text,true);
  begin
    insert into public.lead_bundle_events(bundle_id,item_id,user_id,actor,action,detail)
      values(pack,prospect,idle,idle,'dial_tap','{}');
    raise exception 'A revoked grant recorded activity';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','',true);
  begin
    insert into public.lead_bundle_grants(user_id,bundle_id) values(fresh,topup);
    raise exception 'Reopened archived pack';
  exception when check_violation then null; end;
  perform galaxy_operations.reclaim_inactive_website_leads();
  if (select count(*) from public.lead_bundle_events where user_id=idle and detail->>'reason'='website_inactive_48h')<>3
    then raise exception 'Missing or duplicate revocations'; end if;
  update public.lead_agent_holds set lifted_at=now() where user_id=idle and lifted_at is null;
  insert into public.lead_bundle_grants(user_id,bundle_id,granted_at) values(idle,shared,now());
  if (select reclaim_at from galaxy_operations.website_lead_inactivity where user_id=idle) is distinct from now()+interval '48 hours' then
    raise exception 'Resume did not provide fresh grace'; end if;
end $$;
rollback;
