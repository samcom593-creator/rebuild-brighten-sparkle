-- psql -X -v ON_ERROR_STOP=1 -d test_hourly_refill -f scripts/tests/hourly-lead-refill.sql
-- Use an empty, disposable local PostgreSQL database; the transaction rolls back.
\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database() <> 'test_hourly_refill' or inet_server_addr() is not null
     or to_regclass('public.mat_lead_pool') is not null then raise exception 'Disposable local database required'; end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
end$$;
set local jit=off;
set local work_mem='4MB';
create schema galaxy_operations;
create table client_leads(id uuid primary key,phone_digits text,email text,dob date,state text,first_name text,last_name text,lead_tier text);
create table agentlink_clients(phone text,email text, first_name text,last_name text,date_of_birth date);
create table profiles(id uuid,user_id uuid,phone text,email text);
create table agents(profile_id uuid,user_id uuid);
create table applications(phone text,email text);
create table agentlink_book(client_first_name text,client_last_name text);
\ir fixtures/refill-dnc-view.sql
create table deals(client_phone text);
create table system_settings (key text primary key, value text);
create table mat_lead_pool(
  rid bigint generated always as identity primary key, source text, lead_id uuid, phone10 text,
  first_name text, last_name text, email text, state text, age integer, tier text, tags text,
  flags jsonb, lead_age_days integer, under_9mo boolean, dnc boolean);
create index refill_fixture_previous_source_tier on mat_lead_pool(source,tier);
create index refill_fixture_previous_source_state on mat_lead_pool(source,state);
create index refill_fixture_previous_phone on mat_lead_pool(phone10);
create table lead_bundles (id uuid primary key default gen_random_uuid(), name text, format text, criteria jsonb, note text, created_by uuid);
create table lead_bundle_items (
  bundle_id uuid references lead_bundles(id) on delete cascade, lead_id uuid, source_kind text, phone10 text,
  first_name text,last_name text,email text,state text,age integer,quality_tier text,quality_reason text,status text,
  attrs jsonb,removed_at timestamptz);
create unique index one_live_bundle on lead_bundle_items(phone10) where removed_at is null;
create index prior_phone_status on lead_bundle_items(phone10,status);
create table lead_bundle_grants(bundle_id uuid,user_id uuid,granted_by uuid,note text);
create table lead_bundle_events(bundle_id uuid,user_id uuid,actor uuid,action text,detail jsonb);
create table lead_contact_dnc(phone10 text primary key);
create table readymode_dialer_calls(lead_phone10 text primary key, disposition text);
create table lead_resale_ledger(phone10 text primary key);
-- The policy views' business rules have separate tests. Supply their exact
-- output shapes here to isolate the refill's inventory reads and exclusions.
create table fixture_policy_repost_blocked_phones(phone10 text primary key);
create sequence reads_policy_repost_blocked_phones;
create function read_policy_repost_blocked_phones() returns setof text language plpgsql stable as $$
begin
  perform nextval('public.reads_policy_repost_blocked_phones'), pg_sleep(0.05);
  return query select t.phone10 from public.fixture_policy_repost_blocked_phones t;
end$$;
create view policy_repost_blocked_phones as select read_policy_repost_blocked_phones() as phone10;
create table fixture_released_book_phones(phone10 text primary key);
create sequence reads_released_book_phones;
create function read_released_book_phones() returns setof text language plpgsql stable as $$
begin
  perform nextval('public.reads_released_book_phones'), pg_sleep(0.05);
  return query select t.phone10 from public.fixture_released_book_phones t;
end$$;
create view released_book_phones as select read_released_book_phones() as phone10;

create table fixture_v_leads_sold_already(lead_id uuid primary key);
create sequence reads_v_leads_sold_already;
create function read_v_leads_sold_already() returns setof uuid language plpgsql stable as $$
begin
  perform nextval('public.reads_v_leads_sold_already'), pg_sleep(0.05);
  return query select t.lead_id from public.fixture_v_leads_sold_already t;
end$$;
create view v_leads_sold_already as select read_v_leads_sold_already() as lead_id;
create view v_leads_suppression_all as select lead_id,suppression_reason from v_leads_do_not_dial
  union select lead_id,'HARD_APEX_DEAL_PHONE' from v_leads_sold_already;
create table eligible(agent_id uuid primary key,user_id uuid,first_name text,license_states text[],new_leads integer,
  eligible boolean,last_sign_in_at timestamptz,reason text,state_source text);
create function fn_morning_lead_candidates() returns setof eligible language sql stable as $$select * from eligible$$;
\ir ../../supabase/migrations/20261127163331_lead_blend_hourly_refill.sql
\ir ../../supabase/migrations/20261127163641_lead_blend_inventory_window.sql
alter function fn_lead_blend_inventory(text[],integer,jsonb) rename to refill_reference;
-- Bring the pre-optimization reference up to the two live policy overlays.
do $$
declare d text := pg_get_functiondef('refill_reference(text[],integer,jsonb)'::regprocedure);
begin
  execute replace(replace(d, 'where not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10',
    'where w.phone10 not in (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null) and not exists (select 1 from public.lead_bundle_items i where i.phone10 = w.phone10'),
    'and not coalesce((p.flags->>''current_client'')::boolean, false)',
    'and (not coalesce((p.flags->>''current_client'')::boolean, false) or p.phone10 in (select r.phone10 from public.released_book_phones r))');
end$$;
-- Mimic the existing function identity and privileges for CREATE OR REPLACE.
\ir ../../supabase/migrations/20261127163641_lead_blend_inventory_window.sql
insert into mat_lead_pool(source,lead_id,phone10,first_name,state,age,tier,flags,lead_age_days,under_9mo,dnc)
select case when i%6<3 then 'marketing' else 'dialer' end, md5(i::text)::uuid,
  (5100000000::bigint+i)::text, 'Demo', (array['AZ',' TX ','FL','ca','WA','IL','MN'])[1+i%7],33,
  (array['A','A','B','F','F','C'])[1+i%6],jsonb_build_object('detail',repeat('x',180)),case when i%17>0 then i%701 end,false,false
from generate_series(1,540000) i;
insert into lead_bundle_items(phone10,status) select phone10,'new' from mat_lead_pool where rid%31=0;
insert into lead_resale_ledger select phone10 from mat_lead_pool where rid%29=0;
insert into fixture_v_leads_sold_already select lead_id from mat_lead_pool where rid%71=0;
insert into client_leads(id,phone_digits,first_name,last_name)
select lead_id,phone10,'Demo','Contact '||(rid%50000) from mat_lead_pool;
insert into agentlink_clients(phone) select phone10 from mat_lead_pool where rid%73=0;
insert into agentlink_book values('Demo','Contact 11');

insert into fixture_policy_repost_blocked_phones select phone10 from mat_lead_pool where rid%61=0;
insert into fixture_released_book_phones select phone10 from mat_lead_pool where rid%67=0;
insert into lead_contact_dnc select phone10 from mat_lead_pool where rid%79=0;
insert into readymode_dialer_calls select phone10,'Do Not Call' from mat_lead_pool where rid%83=0;
insert into lead_bundle_items(phone10,status,removed_at) select phone10,'do_not_call',now() from mat_lead_pool where rid%47=0;
update mat_lead_pool set flags=flags || '{"current_client":true}' where rid%67=0 or rid%53=0;
select clock_timestamp() as build_started \gset
\ir ../../supabase/migrations/20261204030000_bounded_hourly_lead_refill.sql
select round(extract(epoch from clock_timestamp()-:'build_started'::timestamptz)*1000) as migration_ms,
  pg_size_pretty(pg_relation_size('mat_lead_pool_refill_newest')) as newest_index,
  pg_size_pretty(pg_relation_size('mat_lead_pool_refill_oldest')) as oldest_index;
\ir ../../supabase/migrations/20261204030000_bounded_hourly_lead_refill.sql
analyze;
select md5(regexp_replace(rtrim(pg_get_viewdef('v_leads_do_not_dial'::regclass,true), E'; \n\r\t'),'[[:space:]]+','','g')) as canonical_dnc_fingerprint;
do $$declare
  cfg record; before_items jsonb; after_items jsonb; t timestamptz; old_ms numeric; new_ms numeric;
begin
  for cfg in select * from (values
    (array['TX','CA','FL'],25,null::jsonb),
    (array['AZ','AZ',null],7,null),
    (array['WA','MN'],25,'[{"source":"dialer","tiers":["missing","missing"],"share":0.8},{"source":"marketing","tiers":["B","A","B"],"share":0.2,"order":"oldest"}]'::jsonb),
    (array['not a state'],25,null),
    (null::text[],25,null)
  ) v(states,n,recipe)
  loop
    t := clock_timestamp();
    select jsonb_agg(to_jsonb(q)) into before_items from refill_reference(cfg.states,cfg.n,cfg.recipe) q;
    old_ms:=extract(epoch from clock_timestamp()-t)*1000; t:=clock_timestamp();
    select jsonb_agg(to_jsonb(q)) into after_items from fn_lead_blend_inventory(cfg.states,cfg.n,cfg.recipe) q;
    new_ms:=extract(epoch from clock_timestamp()-t)*1000;
    if before_items is distinct from after_items then raise exception 'Different result for states %, limit %', cfg.states,cfg.n; end if;
    raise notice 'States %: same ordered % rows, previous % ms, indexed % ms',cfg.states,coalesce(jsonb_array_length(after_items),0),round(old_ms),round(new_ms);
  end loop;
  if has_function_privilege('authenticated','fn_lead_blend_inventory(text[],integer,jsonb)','execute')
    or has_function_privilege('authenticated','galaxy_operations.refill_inventory(text[],integer,jsonb,text[],text[],uuid[],pg_snapshot)','execute')
    or has_function_privilege('authenticated','galaxy_operations.refill_book_protections()','execute')
    then raise exception 'Caller can directly invoke allocator'; end if;
end$$;
-- All three identity lists stay live during a batch. Compare the canonical
-- result across phone, email, client name+DOB, unique/ambiguous book names.
insert into client_leads(id,phone_digits,email,first_name,last_name,dob)
select md5('identity-'||i)::uuid,(5300000000::bigint+i)::text,'demo'||i||'@example.invalid',
       'Fixture','Name '||i,'1980-01-02' from generate_series(1,10)i;
insert into agentlink_clients(phone,email,first_name,last_name,date_of_birth) values
  ('(530) 000-0001','DEMO2@example.invalid','Fixture','Name 3','1980-01-02');
insert into profiles values(md5('profile')::uuid,md5('user')::uuid,'5300000004','demo5@example.invalid');
insert into agents values(md5('profile')::uuid,md5('user')::uuid);
insert into applications values('5300000006','demo7@example.invalid');
insert into agentlink_book values('Fixture','Name 8'),('Fixture','Name 9');
insert into client_leads(id,first_name,last_name) values(md5('second ambiguous')::uuid,'Fixture','Name 9');
do $$declare expected uuid[]; actual uuid[]; ids uuid[]; begin
  select array_agg(md5('identity-'||i)::uuid) into ids from generate_series(1,10)i;
  select array_agg(d.lead_id order by d.lead_id) into expected from v_leads_do_not_dial d where d.lead_id=any(ids);
  select array_agg(d.id order by d.id) into actual from galaxy_operations.refill_dnc_ids(ids) d(id);
  if expected is distinct from actual or cardinality(actual)<>9 then raise exception 'Identity suppression diverged'; end if;
end$$;
-- One state contains only hand-labeled fixtures: each independent hold must
-- exclude its row, including a corrected number that belongs to a protected policy.
insert into mat_lead_pool(source,lead_id,phone10,state,tier,lead_age_days,dnc,flags)
select 'marketing',md5(('test-'||i)::text)::uuid,(5200000000::bigint+i)::text,'OR','A',i,i=1,
case i when 2 then '{"dnc":true}' when 3 then '{"true_dnc":true}' when 4 then '{"import_review_required":true}'
when 5 then '{"current_client":true}' when 6 then '{"current_client":true}' when 7 then '{"replaced_phone10":"5200000009"}' else '{}' end::jsonb
from generate_series(1,16)i;
insert into fixture_released_book_phones values('5200000006');
insert into fixture_policy_repost_blocked_phones values('5200000009');
insert into lead_bundle_items(phone10,status,removed_at) values('5200000008','new',null),('5200000010','do_not_call',now());
insert into readymode_dialer_calls values('5200000011','Do Not Call');
insert into lead_contact_dnc values('5200000012');
insert into lead_resale_ledger values('5200000013');
insert into client_leads(id,phone_digits) values(md5('test-14')::uuid,'5200000014');
insert into agentlink_clients(phone) values('5200000014');
insert into fixture_v_leads_sold_already values(md5('test-15')::uuid);
do $$declare phones text[]; begin
  select array_agg(q.phone10 order by q.phone10) into phones from fn_lead_blend_inventory(array['OR']) q;
  if phones is distinct from array['5200000006','5200000016'] then raise exception 'Wrong eligible leads: %',phones; end if;
end$$;
-- Force a different MVCC snapshot to exercise the live recheck: a newly
-- sold lead and a formerly released current client must both disappear.
insert into client_leads(id,phone_digits) values(md5('test-16')::uuid,'5200000016');
insert into deals values('+1 (520) 000-0016');
insert into fixture_v_leads_sold_already values(md5('test-16')::uuid);
delete from public.fixture_released_book_phones where phone10='5200000006';
do $$declare b record; n int; begin
  select * into b from galaxy_operations.refill_book_protections();
  select count(*) into n from galaxy_operations.refill_inventory(array['OR'],25,null,b.held,
    array_append(b.released,'5200000006'),array_remove(b.sold,md5('test-16')::uuid),'1:1:'::pg_snapshot);
  if n<>0 then raise exception 'A newly sold or no-longer-released lead escaped live validation'; end if;
end$$;
insert into eligible select md5(('agent'||i)::text)::uuid,md5(('user'||i)::text)::uuid,'Agent '||i,array['TX','AZ','FL'],0,true,now(),'ready','fixture' from generate_series(1,24)i;
do $$declare n int; leads int; t timestamptz:=clock_timestamp(); h bigint; r bigint; s bigint; begin
  select last_value into h from reads_policy_repost_blocked_phones;
  select last_value into r from reads_released_book_phones;
  select last_value into s from reads_v_leads_sold_already;
  perform * from fn_grant_morning_leads(true,100);
  perform * from fn_grant_morning_leads(false,0);
  if h<>(select last_value from reads_policy_repost_blocked_phones)
      or r<>(select last_value from reads_released_book_phones) or s<>(select last_value from reads_v_leads_sold_already)
    then raise exception 'Dry-run or zero-cap grant evaluated the policy book'; end if;
  select count(*),sum(g.leads_added) into n,leads from fn_grant_morning_leads(false,100) g where g.decision='granted';
  if n<>24 or leads<>600 or (select count(*) from lead_bundle_grants)<>24
     or (select count(distinct phone10) from lead_bundle_items where bundle_id is not null)<>600 then raise exception 'Incomplete hourly grants'; end if;
  if h+1<>(select last_value from reads_policy_repost_blocked_phones)
      or r+1<>(select last_value from reads_released_book_phones) or s+1<>(select last_value from reads_v_leads_sold_already)
    then raise exception 'Recomputed a whole-book set per recipient'; end if;
  raise notice 'Each expensive policy view ran exactly once across every recipient';
  raise notice 'Actual refill: % agents received % distinct licensed leads in % ms',n,leads,round(extract(epoch from clock_timestamp()-t)*1000);
end$$;
-- Exercise the deployed cron wrapper and grant loop with local-only stand-ins
-- for its announcement, recycle and license-state sweep.
create or replace function public.fn_morning_leads_recycle(p_dry_run boolean default true,p_days integer default null)
returns jsonb language sql as $$select '{}'::jsonb$$;
create function public.fn_morning_leads_announce(boolean) returns jsonb language plpgsql as $$
begin
  if current_setting('fixture.fail_announce',true)='yes' then raise exception 'fixture announcement failure'; end if;
  return '{}'::jsonb;
end$$;
create function public.fn_license_state_ask_sweep(boolean) returns jsonb language sql as $$select '{}'::jsonb$$;
\ir ../../supabase/migrations/20261204031500_hourly_refill_receipt.sql
\ir ../../supabase/migrations/20261204031500_hourly_refill_receipt.sql
do $$declare
  report jsonb; previous galaxy_operations.hourly_refill_receipt; receipt galaxy_operations.hourly_refill_receipt;
  pack_count int;
begin
  if has_table_privilege('anon','galaxy_operations.hourly_refill_receipt','select')
      or has_table_privilege('authenticated','galaxy_operations.hourly_refill_receipt','select')
      or has_table_privilege('service_role','galaxy_operations.hourly_refill_receipt','update')
      or not has_table_privilege('service_role','galaxy_operations.hourly_refill_receipt','select')
    then raise exception 'Wrong refill receipt privileges'; end if;
  update eligible set eligible=false,reason='full';
  report:=fn_morning_leads_cron();
  if not (report?'skipped') or exists(select 1 from galaxy_operations.hourly_refill_receipt)
    then raise exception 'Disabled job wrote a receipt'; end if;
  insert into system_settings(key,value) values('morning_leads_enabled','true')
    on conflict(key) do update set value=excluded.value;
  insert into eligible select md5('cron-agent-'||i)::uuid,md5('cron-user-'||i)::uuid,'Synthetic',array['AZ'],
    20,true,now(),'ready','fixture' from generate_series(1,101)i;
  select count(*) into pack_count from lead_bundle_grants;
  report:=fn_morning_leads_cron();
  select * into strict receipt from galaxy_operations.hourly_refill_receipt;
  if report->>'ran'<>'true' or jsonb_array_length(report->'granted')<>101
      or receipt.granted_packs<>100 or receipt.granted_leads<>500
      or (select count(*) from lead_bundle_grants)<>pack_count+100
      or receipt.started_at>receipt.completed_at
    then raise exception 'Actual grants or completion time incorrect'; end if;
  update eligible set eligible=false,reason='full';
  report:=fn_morning_leads_cron();
  select * into strict previous from galaxy_operations.hourly_refill_receipt;
  if report->>'ran'<>'true' or previous.granted_packs<>0 or previous.granted_leads<>0
      or previous.started_at<receipt.completed_at then raise exception 'Zero-eligible run missing'; end if;
  update eligible set eligible=true where agent_id=md5('cron-agent-1')::uuid;
  perform set_config('fixture.fail_announce','yes',true);
  begin
    perform fn_morning_leads_cron();
    raise exception 'Expected fixture announcement failure';
  exception when raise_exception then
    if sqlerrm<>'fixture announcement failure' then raise; end if;
  end;
  update system_settings set value='false' where key='morning_leads_enabled';
  report:=fn_morning_leads_cron();
  select * into strict receipt from galaxy_operations.hourly_refill_receipt;
  if not (report?'skipped') or receipt is distinct from previous
      or (select count(*) from lead_bundle_grants)<>pack_count+100
    then raise exception 'Failed/disabled run changed the last success or assignments'; end if;
  raise notice 'Cron receipt: 100 committed packs/500 leads, one deferred, followed by a zero-eligible success; disabled and rolled-back runs preserve the receipt';
end$$;
set local role service_role;
do $$begin
  if (select count(*) from galaxy_operations.hourly_refill_receipt where singleton and granted_packs=0 and granted_leads=0)<>1 then
    raise exception 'Service-role production readback missing'; end if;
end$$;
reset role;
-- Confirm a new identity rule immediately takes effect through the fallback.
alter view public.v_leads_do_not_dial rename to fixture_original_dnc;
create view public.v_leads_do_not_dial as select md5('future-dnc-rule')::uuid as lead_id;
do $$begin
  if not exists(select 1 from galaxy_operations.refill_dnc_ids(array[md5('future-dnc-rule')::uuid])) then
    raise exception 'A new canonical DNC rule was bypassed'; end if;
end$$;
rollback;
