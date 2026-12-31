-- psql -X -v ON_ERROR_STOP=1 -d <empty disposable database> -f scripts/sql/lead-routing-test.sql
-- Real migrations and builders, synthetic identities and no outbound integrations.
begin;
create schema auth;
create schema galaxy_operations;
create role anon;
create role authenticated;
create role service_role;
create table public.profiles(id uuid,full_name text,state text);
create table public.us_state_timezones(state text);
insert into public.us_state_timezones values('GA'),('WI');
create table galaxy_operations.no_sale_removals(run_id bigint,user_id uuid,restored_at timestamptz);
create table galaxy_operations.lead_removal_runs(id bigint,reason text);
create table public.system_settings(key text primary key,value text);
create table public.agents(id uuid primary key default gen_random_uuid(),user_id uuid default gen_random_uuid(),
 canonical_agent_id uuid, status text default 'active',license_status text default 'licensed',created_at timestamptz default now(),
 display_name text,profile_id uuid,is_inactive boolean,is_deactivated boolean,account_mode text,agent_code text);
create table public.deals(id uuid default gen_random_uuid(),agent_id uuid,contract_writer_agent_id uuid,posted_at timestamptz default now(),
 duplicate_of_deal_id uuid,status text default 'posted',client_phone text);
create table public.client_leads(id uuid primary key,phone_digits text,has_existing_policy boolean,policy_carrier text,
 policy_monthly_premium numeric,policy_annual_premium numeric,dob date,street_address text);
create table public.mat_lead_pool(rid uuid default gen_random_uuid(),source text default 'marketing',lead_id uuid,
 phone10 text,first_name text,last_name text,email text,state text,age int,tier text default 'A',tags text,
 flags jsonb default '{}',lead_age_days int,under_9mo boolean,dnc boolean default false);
create table public.lead_bundles(id uuid primary key default gen_random_uuid(),name text,format text,criteria jsonb,note text,created_by uuid,archived_at timestamptz);
create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(),bundle_id uuid,lead_id uuid,source_kind text,
 phone10 text,first_name text,last_name text,email text,state text,age int,quality_tier text,quality_reason text,
 status text default 'new',attrs jsonb default '{}',removed_at timestamptz,callback_at timestamptz);
create unique index one_phone on public.lead_bundle_items(phone10) where removed_at is null;
create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(),bundle_id uuid,user_id uuid,granted_by uuid,
 note text,revoked_by uuid,revoked_at timestamptz,granted_at timestamptz default now());
create table public.lead_bundle_events(bundle_id uuid,item_id uuid,user_id uuid,actor uuid,action text,detail jsonb);
create table public.lead_phone_reveals(item_id uuid);
create table public.readymode_leads(phone10 text,attrs jsonb,address text);
create table public.readymode_dialer_calls(lead_phone10 text,disposition text);
create table public.lead_contact_dnc(phone10 text);
create table public.released_book_phones(phone10 text);
create table public.lead_resale_ledger(phone10 text);
create table public.v_leads_sold_already(lead_id uuid);
create table auth.sessions(id uuid,user_id uuid);
create function auth.uid() returns uuid language sql as $$select null::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
create function public.is_sam() returns boolean language sql as $$select false$$;
create function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select false$$;
create function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select false$$;
create function public.fn_agent_lead_states(uuid) returns table(states text[],source text) language sql as $$select array['GA'],'test'::text$$;
create function public.fn_lead_blend_recipe() returns jsonb language sql as $$select '[{"source":"marketing","tiers":["A"],"share":1}]'::jsonb$$;
create function galaxy_operations.lead_recipient_available(uuid) returns boolean language sql as $$select true$$;
create function galaxy_operations.refill_dnc_ids(uuid[]) returns setof uuid language sql as $$select null::uuid where false$$;
create function galaxy_operations.refill_book_protections() returns table(held text[],released text[],sold uuid[],book_snapshot pg_snapshot)
 language sql as $$select '{}'::text[],'{}'::text[],'{}'::uuid[],pg_current_snapshot()$$;

create table public.pipeline_flip_referrals(deal_id uuid primary key,referrer_agent_id uuid,writer_agent_id uuid);
create table galaxy_operations.lead_pool_held_phones_current(phone10 text);
create table galaxy_operations.lead_pool_released_phones_current(phone10 text);

-- Use the deployed owner mirror so a redirected grant cannot pass as a successful copy.
CREATE OR REPLACE FUNCTION galaxy_operations.mirror_sam_login_grant()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.user_id <> '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid then return null; end if;
  begin
    if new.revoked_at is null then
      insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
      select new.bundle_id, '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid, new.granted_by, 'Same pack on Sam''s info@ login'
       where not exists (select 1 from public.lead_bundle_grants g where g.bundle_id = new.bundle_id
                           and g.user_id = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid and g.revoked_at is null);
    elsif tg_op = 'UPDATE' and old.revoked_at is null then
      update public.lead_bundle_grants set revoked_at = new.revoked_at, revoked_by = new.revoked_by
       where bundle_id = new.bundle_id and user_id = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid and revoked_at is null;
    end if;
  exception when others then
    return null;   -- the main login's own grant always stands
  end;
  return null;
end $function$;
create trigger trg_mirror_sam_login_grant after insert or update of revoked_at on public.lead_bundle_grants
  for each row execute function galaxy_operations.mirror_sam_login_grant();

\ir ../../supabase/migrations/20261230070131_proven_policyholders.sql
do $$
declare newcomer public.agents; veteran public.agents; pack uuid; result jsonb;
begin
  insert into agents default values returning * into newcomer;
  insert into agents default values returning * into veteran;
  insert into deals(agent_id,contract_writer_agent_id) select veteran.id,newcomer.id from generate_series(1,5);
  insert into deals(agent_id) select newcomer.id from generate_series(1,4);
  assert not (select proven from galaxy_operations.lead_proof(newcomer.user_id));
  assert (select proven from galaxy_operations.lead_proof(veteran.user_id));
  assert galaxy_operations.premium_policy('Americo',null,null,62.61);
  assert not galaxy_operations.premium_policy('Senior Life',null,null,62.61);
  assert galaxy_operations.premium_policy(null,'62.61',null,62.61);
  assert not galaxy_operations.premium_policy(null,'62.60','9999',62.61);
  assert galaxy_operations.premium_policy(null,null,'756',62.61);
  begin
    perform public.owner_lead_proof(newcomer.user_id,true);
    raise exception 'non-owner override accepted';
  exception when insufficient_privilege then null; end;
  insert into mat_lead_pool(phone10,state) values ('5550000001','GA'),('5550000002','WI'),('5550000003','GA');
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_items(bundle_id,phone10,attrs) values
    (pack,'5550000004','{"policy_carrier":"Americo"}'),(pack,'5550000005','{}');
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,newcomer.user_id);
  result:=galaxy_operations.pack_receipt(pack,newcomer.user_id);
  assert result @> '{"premium_skipped":1,"replacements":1,"items":2}',result::text;
  assert not exists(select from lead_bundle_items where removed_at is null and phone10 in ('5550000002','5550000004'));
  insert into lead_bundle_items(bundle_id,phone10,attrs) values(pack,'5550000006','{"policy_monthly_premium":75}');
  assert not exists(select from lead_bundle_items where phone10='5550000006' and removed_at is null);
  insert into galaxy_operations.proven_lead_agents(agent_id,enabled,changed_by) values(newcomer.id,true,veteran.user_id);
  insert into lead_bundle_items(bundle_id,phone10,attrs) values(pack,'5550000006','{"policy_monthly_premium":75}');
  assert exists(select from lead_bundle_items where phone10='5550000006' and removed_at is null);
  update galaxy_operations.proven_lead_agents set enabled=false;
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,veteran.user_id);
  insert into lead_bundle_items(bundle_id,phone10,attrs) values(pack,'5550000004','{"policy_carrier":"Americo"}');
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,newcomer.user_id);
  assert not exists(select from lead_bundle_grants where bundle_id=pack and user_id=newcomer.user_id);
  assert exists(select from lead_bundle_items where bundle_id=pack and phone10='5550000004' and removed_at is null);
  update lead_bundle_grants set revoked_at=now() where bundle_id=pack;
  update lead_bundle_grants set user_id=newcomer.user_id,revoked_at=null where bundle_id=pack;
  assert not exists(select from lead_bundle_grants where bundle_id=pack and revoked_at is null);
  update system_settings set value='4' where key='premium_lead_min_deals';
  assert (select proven from galaxy_operations.lead_proof(newcomer.user_id));
  update system_settings set value='5' where key='premium_lead_min_deals';
  insert into client_leads(id,phone_digits,has_existing_policy,policy_carrier)
    values(gen_random_uuid(),'5550000008',true,'Americo');
  assert galaxy_operations.premium_item(null,'5550000008','{}');
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,newcomer.user_id);
  insert into lead_bundle_items(bundle_id,phone10,removed_at) values(pack,'5550000008',now());
  update lead_bundle_items set removed_at=null where bundle_id=pack;
  assert not exists(select from lead_bundle_items where bundle_id=pack and removed_at is null);
end $$;

create table auth.users(id uuid,last_sign_in_at timestamptz);

create table public.lead_agent_holds(id uuid default gen_random_uuid(),user_id uuid,held_by uuid,
  reason text,departure_confirmed boolean,held_at timestamptz,lifted_at timestamptz);
create table public.dialer_agent_logins(user_id uuid,active boolean);
create table galaxy_operations.lead_use_metrics(user_id uuid,calculated_at timestamptz,stale_unworked int,inventory int);
create table galaxy_operations.my_leads_blocked_items(item_id uuid);
create table galaxy_operations.my_leads_released_phones(phone10 text);
create table galaxy_operations.website_lead_inactivity(user_id uuid,reclaim_at timestamptz);
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create function public.fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
create function public.fn_agent_is_suspended(uuid) returns boolean language sql as $$select false$$;
create function public.is_placeholder_agent(text,uuid) returns boolean language sql as $$select false$$;
create function public.fn_agent_can_write_business(uuid) returns boolean language sql as $$select true$$;
create function public.fn_agent_interview_state(uuid) returns text language sql as $$select 'done'::text$$;
create function public.lead_calling_window(text,text) returns table(callable boolean,opens_at timestamptz)
 language sql as $$select true,null::timestamptz$$;
create function galaxy_operations.lead_under_review(uuid) returns boolean language sql as $$select false$$;
create function galaxy_operations.lead_rule_exempt(uuid) returns boolean language sql as $$select false$$;
create function galaxy_operations.lead_view_paused(uuid) returns boolean language sql as $$select false$$;
create function galaxy_operations.workspace_membership(uuid) returns text language sql as $$select 'member'::text$$;
create function galaxy_operations.import_review_active(text,uuid,text,jsonb) returns boolean language sql as $$select false$$;

\ir ../../supabase/migrations/20261230070231_callable_lead_gap.sql
do $$
declare seller agents; pack uuid; other agents; n int;
begin
  insert into agents(display_name) values('Fixture seller') returning * into seller;
  insert into auth.users values(seller.user_id,now());
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,seller.user_id);
  insert into lead_bundle_items(bundle_id,phone10,state)
    select pack,(5550000100+j)::text,'WI' from generate_series(1,30) j;
  insert into galaxy_operations.lead_use_metrics values(seller.user_id,now(),30,30);
  assert not galaxy_operations.fresh_lead_allocation_paused(seller.user_id);
  assert exists(select from owner_lead_gap() where agent_id=seller.id and can_refill and callable=0);
  begin
    perform owner_refill_lead_gap(seller.id);
    raise exception 'service role must not be able to refill';
  exception when insufficient_privilege then null; end;
  -- Just one matching lead, outside the regular blend. A ready seller must not end at zero.
  insert into mat_lead_pool(phone10,state,tier) values ('5550000100','GA','B');
  select leads_added into n from fn_grant_morning_leads(false,1,seller.id);
  assert n=1, 'Morning build lost its one in-state match';
  assert exists(select from owner_lead_gap() where agent_id=seller.id and callable=1);
  insert into agents(display_name) values('Paused seller') returning * into other;
  insert into auth.users values(other.user_id,now());
  insert into lead_agent_holds(user_id,held_by,reason) values(other.user_id,seller.user_id,'Owner hold');
  assert exists(select from owner_lead_gap() where agent_id=other.id and not can_refill);
  insert into mat_lead_pool(phone10,state) select (5550000200+j)::text,'GA' from generate_series(1,30) j;
  perform fn_grant_morning_leads(false,1,other.id);
  perform fn_grant_morning_leads(false,1,seller.id);
  assert not exists(select from owner_lead_gap() where agent_id=seller.id);
  assert not exists(select from lead_bundle_grants where user_id=other.user_id);
  insert into system_settings(key,value) values('autopilot_production_gate_enabled','false');
  insert into agents(display_name) values('Automatic hold') returning * into other;
  insert into auth.users values(other.user_id,now());
  insert into lead_agent_holds(user_id,reason,held_at)
    values(other.user_id,'autopilot: no production the prior day',now()-interval '1 day');
  assert exists(select from owner_lead_gap() where agent_id=other.id and can_refill and action='Lift hold and refill');
  perform fn_grant_morning_leads(false,1,other.id);
  assert exists(select from lead_agent_holds where user_id=other.user_id and lifted_at is not null);
  assert exists(select from lead_bundle_grants where user_id=other.user_id);
end $$;
do $$
declare seller agents; bundle uuid;
begin
  insert into agents(display_name,license_status,profile_id) values('Handoff seller','unlicensed',gen_random_uuid()) returning * into seller;
  insert into profiles(id,state) values(seller.profile_id,'WI');
  insert into auth.users values(seller.user_id,now());
  insert into lead_bundles default values returning id into bundle;
  insert into lead_bundle_items(bundle_id,phone10,attrs) values(bundle,'5550004001','{"policy_carrier":"Americo"}');
  insert into lead_bundle_grants(bundle_id,user_id) values(bundle,seller.user_id);
  assert exists(select from lead_bundle_items where bundle_id=bundle and removed_at is null and state='WI');
  insert into mat_lead_pool(phone10,state) values('5550004002','GA');
  perform fn_grant_morning_leads(false,1,seller.id);
  assert exists(select from lead_bundle_grants g join lead_bundle_items i on i.bundle_id=g.bundle_id
    where g.user_id=seller.user_id and i.state='GA' and i.removed_at is null);
end $$;
do $$
declare
  main constant uuid:='71826bba-5577-4810-a226-1f6f2ad5288a';
  mirror constant uuid:='811fc5f4-05f4-446e-a916-445ce7fd051f';
  missing uuid:=gen_random_uuid();
  root uuid; pack uuid; seller agents; writer agents; flipped uuid;
begin
  insert into agents(user_id) values(main) returning id into root;
  insert into agents(user_id,canonical_agent_id) values(mirror,root);
  assert (select agent=root and deals=0 and proven from galaxy_operations.lead_proof(main));
  assert (select agent=root and deals=0 and proven from galaxy_operations.lead_proof(mirror));
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_items(bundle_id,phone10,attrs)
    select pack,(5550005000+j)::text,'{"policy_carrier":"Americo"}' from generate_series(1,200) j;
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,main);
  assert (select count(distinct user_id)=2 from lead_bundle_grants where bundle_id=pack and user_id in(main,mirror));
  assert (select count(*)=200 from lead_bundle_items where bundle_id=pack and removed_at is null);
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,missing);
  assert exists(select from lead_bundle_grants g join galaxy_operations.premium_skips s on s.grant_id=g.id
    where g.bundle_id=pack and g.user_id=missing and s.unresolved_user=missing and s.skipped=0);
  insert into agents(license_status) values('unlicensed') returning * into seller;
  insert into agents default values returning * into writer;
  insert into deals(agent_id,contract_writer_agent_id) select seller.id,writer.id from generate_series(1,4);
  insert into deals(agent_id) values(writer.id) returning id into flipped;
  insert into pipeline_flip_referrals values(flipped,seller.id,writer.id);
  assert (select deals=5 and proven from galaxy_operations.lead_proof(seller.user_id));
  assert (select deals=0 and not proven from galaxy_operations.lead_proof(writer.user_id));
end $$;

do $$
declare seller agents; pack uuid; added int;
begin
  insert into agents(display_name) values('Fresh leads') returning * into seller;
  insert into auth.users values(seller.user_id,now());
  insert into lead_bundles default values returning id into pack;
  insert into lead_bundle_grants(bundle_id,user_id) values(pack,seller.user_id);
  insert into lead_bundle_items(bundle_id,phone10,state,status)
    select pack,(5550006000+j)::text,case when j=41 then 'WI' else 'GA' end,
      case when j<=30 then 'no_answer' else 'new' end from generate_series(1,41) j;
  assert exists(select from fn_morning_lead_candidates() where agent_id=seller.id and new_leads=10 and reason='has_leads');
  update lead_bundle_items set status='appointment' where phone10='5550006040';
  assert exists(select from fn_morning_lead_candidates() where agent_id=seller.id and new_leads=9 and eligible);
  insert into mat_lead_pool(phone10,state) select (5550006100+j)::text,'GA' from generate_series(1,25) j;
  select leads_added into added from fn_grant_morning_leads(false,1,seller.id);
  assert added=16, 'No-answers and appointments must not shrink fresh packs';
  assert exists(select from fn_morning_lead_candidates() where agent_id=seller.id and new_leads=25 and not eligible);
end $$;

create function public.can_view_sold_calls() returns boolean language sql as $$select true$$;
do $$
declare seller agents; pack uuid; added int;
begin
  insert into agents(display_name) values('Example seller') returning * into seller;
  begin
    perform lead_pool_assign('marketing','{"states":["WI"]}',25,seller.user_id);
    raise exception 'Wrong state selection accepted';
  exception when invalid_parameter_value then
    assert sqlerrm like 'Example seller can only take leads from: GA.%',sqlerrm;
  end;
  update agents set license_status=null where id=seller.id;
  begin
    perform lead_pool_assign('marketing','{}',25,seller.user_id);
    raise exception 'Missing state accepted';
  exception when invalid_parameter_value then
    assert sqlerrm like 'Example seller has no state on file%Add it to their license record%',sqlerrm;
  end;
  update agents set license_status='licensed' where id=seller.id;
  insert into lead_bundles default values returning id into pack;
  -- The first hundred are premium. The eligible card beyond them must still be found.
  insert into mat_lead_pool(phone10,state,flags,lead_age_days)
    select (5550007100+j)::text,'GA','{"policy_carrier":"Americo"}',0 from generate_series(1,100) j;
  insert into mat_lead_pool(phone10,state,lead_age_days) values ('5550007300','GA',1);
  insert into galaxy_operations.lead_pool_held_phones_current(phone10)
    select phone10 from mat_lead_pool where lead_age_days is null;
  added:=galaxy_operations.fill_standard_pack(pack,seller.user_id,1);
  assert added=1 and exists(select from lead_bundle_items where bundle_id=pack and phone10='5550007300');
end $$;

-- A new protection can land after the snapshot. Simulate the authoritative
-- assignment trigger rejecting a whole statement, then a fresh live read.
create function public.fixture_live_protection() returns trigger language plpgsql as $$
begin
  if new.phone10='5550007400' then
    raise exception 'This client is protected from lead assignment.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger fixture_live_protection before insert on public.lead_bundle_items
  for each row execute function public.fixture_live_protection();
create or replace function galaxy_operations.refill_book_protections()
returns table(held text[],released text[],sold uuid[],book_snapshot pg_snapshot)
language sql as $$select array['5550007400'],'{}'::text[],'{}'::uuid[],pg_current_snapshot()$$;
do $$
declare seller agents; pack uuid;
begin
  insert into agents default values returning * into seller;
  insert into lead_bundles default values returning id into pack;
  insert into mat_lead_pool(phone10,state,tier,lead_age_days)
    values ('5550007400','GA','A',-2),('5550007401','GA','A',-1);
  assert galaxy_operations.fill_standard_pack(pack,seller.user_id,1)=1;
  assert exists(select from lead_bundle_items where bundle_id=pack and phone10='5550007401');
end $$;
-- Reapplying either migration must not reset settings or require fresh tables.
update system_settings set value='6' where key='premium_lead_min_deals';
\ir ../../supabase/migrations/20261230070131_proven_policyholders.sql
\ir ../../supabase/migrations/20261230070231_callable_lead_gap.sql
do $$
begin
  assert (select value='6' from system_settings where key='premium_lead_min_deals');
end $$;
\ir producer-stock-test.sql
\ir lead-waiting-counts-test.sql
rollback;
