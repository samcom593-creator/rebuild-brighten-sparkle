-- Included by lead-routing-test.sql inside its disposable transaction.
alter table lead_bundle_items add column added_at timestamptz default now(),
  add column attempts int default 0,add column last_dialed_at timestamptz,
  add column next_action text,add column status_at timestamptz;
alter table lead_bundles add column created_at timestamptz default now();
create table galaxy_operations.hourly_refill_receipt(singleton boolean,completed_at timestamptz);
create table user_roles(user_id uuid,role text);
create table v_book_of_business(agent_id uuid,client_state text,client_state_source text,policy_number text);
create function galaxy_operations.pos_drop_phones() returns text[] language sql as $$select '{}'::text[]$$;
create function public.lead_pool_candidates_for_phones(text,jsonb,text[])
  returns table(phone10 text,tier text,flags jsonb) language sql as $$
  select phone10,tier,flags from public.mat_lead_pool where source=$1
$$;
create function galaxy_operations.is_sam_login_mirror(p_bundle uuid,p_user uuid)
returns boolean language sql as $$
  select p_user='811fc5f4-05f4-446e-a916-445ce7fd051f' and exists(
    select from public.lead_bundle_grants where bundle_id=p_bundle and user_id='71826bba-5577-4810-a226-1f6f2ad5288a' and revoked_at is null)
$$;
-- Supply the #613 monthly protection contract in this isolated routing fixture.
create table fixture_month_kept(user_id uuid primary key);
create function galaxy_operations.lead_box_kept_users() returns setof uuid language sql stable as $$
  select user_id from public.fixture_month_kept
$$;
create function galaxy_operations.lead_box_kept(uuid) returns boolean language sql stable as $$
  select $1 in (select galaxy_operations.lead_box_kept_users())
$$;
create index fixture_pack on lead_bundle_items(bundle_id);
create index fixture_pool on mat_lead_pool(phone10);
create index fixture_rid on mat_lead_pool(rid);
create index fixture_phone on lead_bundle_items(phone10);
create index fixture_sale on deals(agent_id);
create index fixture_states on mat_lead_pool(source,tier,upper(btrim(state)),lead_age_days,phone10);

\ir ../../supabase/migrations/20261230114501_producer_stock.sql
\ir ../../supabase/migrations/20261230114501_producer_stock.sql

-- Same statement trigger as production. The test book has distinct phones
-- so neither the held-phone list nor the DNC filter can hide a regression.
alter table client_leads add column phone_e164 text, add column policy_number text,
  add column first_name text, add column last_name text;
create index fixture_source_phone on client_leads(phone_digits);
create table policy_repost_holds(phone10 text,policy_key text,dob date,name_key text);
create view policy_repost_entries as select * from policy_repost_holds;
create function public.repost_policy_key(text) returns text immutable language sql as
  $$select nullif(lower(regexp_replace($1,'[^A-Za-z0-9]','','g')),'')$$;
create function public.consumer_phone10(text) returns text immutable language sql as
  $$select right($1,10)$$;
create function public.fn_carrier_name_key(text) returns text immutable language sql as
  $$select nullif(lower(btrim($1)),'')$$;
\ir ../../supabase/migrations/20261204030500_lead_assignment_policy_guard.sql
create trigger fixture_refill_guard after insert on lead_bundle_items
  referencing new table as new_items for each statement execute function public.guard_lead_book_assignment();

\ir ../../supabase/migrations/20261231011501_skip_protected_refill_candidates.sql
\ir ../../supabase/migrations/20261231011501_skip_protected_refill_candidates.sql

-- Keep prior cases out of the scheduler and give the fixtures a clean pool.
update agents set is_inactive=true;
update mat_lead_pool set dnc=true;
insert into system_settings(key,value) values('morning_leads_enabled','true')
  on conflict(key) do update set value='true';
insert into mat_lead_pool(phone10,state,tier,lead_age_days)
  select (6000000000+n)::text,'GA','A',n from generate_series(1,3080) n;
insert into mat_lead_pool(phone10,state,tier,lead_age_days,flags)
  values('6000004001','GA','A',-1,'{"policy_carrier":"Americo"}'),
        ('6000004002','GA','A',-1,'{"policy_monthly_premium":100}'),
        ('6000004003','GA','A',-1,'{"true_dnc":true}'),
        ('6000004004','WI','A',-1,'{}');
analyze mat_lead_pool;
do $$
declare
  seller agents;
  older agents;
  pack uuid;
  n int;
  day_start timestamptz:=((now() at time zone 'America/Phoenix')::date)::timestamp at time zone 'America/Phoenix';
begin
  insert into agents(display_name) values('Yesterday') returning * into seller;
  insert into agents(display_name) values('Three days ago') returning * into older;
  insert into auth.users values(seller.user_id,now()),(older.user_id,now());
  insert into deals(agent_id,posted_at,contract_writer_agent_id) values
    (seller.id,day_start-interval '24 hours',older.id),(older.id,day_start-interval '3 days',null);
  insert into deals(agent_id,status) values(older.id,'draft'),(older.id,'duplicate');
  insert into deals(agent_id,duplicate_of_deal_id) values(older.id,gen_random_uuid());
  insert into deals(agent_id,posted_at) values(older.id,now()+interval '2 hours');
  assert (select stocked from galaxy_operations.stock_rules where agent_id=seller.id);
  assert not (select stocked from galaxy_operations.stock_rules where agent_id=older.id);
  begin
    perform owner_stock_set(older.id,true);
    raise exception 'unauthorized override';
  exception when insufficient_privilege then null; end;
  begin
    perform owner_stock_board();
    raise exception 'unauthorized read';
  exception when insufficient_privilege then null; end;
  -- Ordinary pack, even when a seller is outside the deal window.
  select leads_added into n from fn_grant_morning_leads(false,1,older.id);
  assert n>0 and n<=25,format('normal pack %s',n);
  insert into v_book_of_business values(seller.id,'WI','area_code','sample');
  assert galaxy_operations.stock_tick()=0;
  assert not ('WI'=any((select states from galaxy_operations.delivery_states(seller.id))::text[]));
  insert into galaxy_operations.lead_use_metrics values(seller.user_id,now(),3000,3000);
  for i in 1..6 loop
    n:=galaxy_operations.stock_tick();
    assert n=500,format('round %s added %s',i,n);
    select bundle_id into pack from galaxy_operations.stock_control where agent_id=seller.id;
    assert (select count(*) from lead_bundle_items where bundle_id=pack and removed_at is null)=500*i;
    if i=1 then
      update lead_bundle_grants set granted_at=now()-interval '5 days' where bundle_id=pack;
      insert into galaxy_operations.website_lead_inactivity values(seller.user_id,now()-interval '1 minute');
      assert not galaxy_operations.fresh_lead_allocation_paused(seller.user_id);
      assert galaxy_operations.reclaim_inactive_website_leads()=0;
    end if;
  end loop;
  assert galaxy_operations.stock_tick()=0;
  assert not exists(select from lead_bundle_items where bundle_id=pack and
    (phone10 like '6000004%' or state<>'GA' or galaxy_operations.premium_item(lead_id,phone10,attrs)));
  assert (select stock=3000 from galaxy_operations.lead_routing(true) where agent_id=seller.id);
  assert (select stock between 1 and 25 from galaxy_operations.lead_routing(true) where agent_id=older.id);
  -- A normal pack outside the two-day window can still be protected by #613.
  insert into fixture_month_kept values(older.user_id);
  insert into galaxy_operations.website_lead_inactivity values(older.user_id,now()-interval '1 minute');
  assert not galaxy_operations.stock_protected(older.user_id);
  assert galaxy_operations.reclaim_inactive_website_leads()=0;
  assert exists(select from lead_bundle_grants where user_id=older.user_id and revoked_at is null);
  begin
    insert into lead_bundle_grants(bundle_id,user_id) values(pack,older.user_id);
    raise exception 'shared live stock';
  exception when insufficient_privilege then null; end;
  update lead_bundle_items set status='sold' where id=(select id from lead_bundle_items where bundle_id=pack limit 1);
  update galaxy_operations.stock_control set checked_at=now()-interval '5 minutes' where agent_id=seller.id;
  insert into galaxy_operations.hourly_refill_receipt values(true,now());
  assert exists(select from owner_lead_gap() where agent_id=seller.id and reason like '1 short%');
  assert galaxy_operations.stock_tick()=1;
  update deals set posted_at=day_start-interval '3 days' where agent_id=seller.id;
  update galaxy_operations.stock_control set due_at=null where agent_id=seller.id;
  assert galaxy_operations.stock_tick()=0;
  assert (select stock=3000 from galaxy_operations.lead_routing(true) where agent_id=seller.id);
  assert not galaxy_operations.fresh_lead_allocation_paused(seller.user_id);
  assert galaxy_operations.reclaim_inactive_website_leads()=0;
end $$;

-- Owner settings, canonical login mirror, shortage, premium and manual holds.
create or replace function public.is_sam() returns boolean language sql as $$select true$$;
do $$
declare
  main agents;
  alias_login agents;
  pack uuid;
  n int;
begin
  update agents set account_mode='admin',is_inactive=false where user_id='71826bba-5577-4810-a226-1f6f2ad5288a' returning * into strict main;
  update agents set is_inactive=false where user_id='811fc5f4-05f4-446e-a916-445ce7fd051f' returning * into strict alias_login;
  insert into auth.users values(main.user_id,now()),(alias_login.user_id,now());
  insert into deals(agent_id) values(alias_login.id);
  assert (select stocked from public.owner_stock_board() where agent_id=main.id);
  assert not exists(select from public.owner_stock_board() where agent_id=alias_login.id);
  assert public.owner_stock_set(main.id,false);
  assert galaxy_operations.stock_tick()=0;
  assert public.owner_stock_set(main.id,true);
  insert into lead_agent_holds(user_id,held_by) values(main.user_id,main.user_id);
  assert galaxy_operations.stock_tick()=0;
  assert (select blocked from public.owner_stock_board() where agent_id=main.id);
  update lead_agent_holds set lifted_at=now() where user_id=main.user_id;
  assert public.owner_stock_set(main.id,null);
  insert into v_book_of_business values(main.id,'WI','on_file','policy');
  update galaxy_operations.stock_written_states set refreshed_at=now()-interval '2 hours';
  assert galaxy_operations.stock_tick()=0;
  n:=galaxy_operations.stock_tick();
  assert n between 1 and 499,format('partial pack %s',n);
  select bundle_id into pack from galaxy_operations.stock_control where agent_id=main.id;
  assert (select count(*)=2 from lead_bundle_grants where bundle_id=pack and revoked_at is null);
  assert exists(select from lead_bundle_items where bundle_id=pack and state='WI');
  assert exists(select from lead_bundle_items where bundle_id=pack and attrs->>'policy_carrier'='Americo');
  assert exists(select from public.owner_stock_board() where agent_id=main.id and shortage and stock=n and forced is null);
  assert exists(select from public.owner_lead_gap() where agent_id=main.id and action like 'No more free matches%');
  assert not exists(select from lead_bundle_items where removed_at is null group by phone10 having count(*)>1);
end $$;

-- The real host has continuously active WAL senders. Both load probes must
-- filter by backend type, including when the fixture runs without replication.
do $$
declare body text:=pg_get_functiondef('galaxy_operations.stock_tick()'::regprocedure);
begin
  assert regexp_count(body, 'pg_catalog[.]pg_stat_activity where backend_type=''client backend''')=2,
    'Both stock load checks must ignore replication and background processes';
end $$;

-- A fresh morning receipt must not wake an exhausted search for 30 minutes.
do $$
declare seller uuid; pack uuid;
begin
  select agent_id,bundle_id into strict seller,pack from galaxy_operations.stock_control where shortage;
  assert exists(select from public.owner_stock_board() where agent_id=seller and short_states=array['GA','WI']);
  insert into mat_lead_pool(phone10,state) values('6011111111','GA');
  update galaxy_operations.stock_control set checked_at=now()-interval '29 minutes',due_at=now()+interval '1 minute'
    where agent_id=seller;
  assert galaxy_operations.stock_tick()=0;
  assert not exists(select from lead_bundle_items where bundle_id=pack and phone10='6011111111');
  update galaxy_operations.stock_control set checked_at=now()-interval '30 minutes',due_at=now() where agent_id=seller;
  assert galaxy_operations.stock_tick()=1;
  assert exists(select from lead_bundle_items where bundle_id=pack and phone10='6011111111');
end $$;

-- Fresh, abundant fallback inventory cannot take priority over license states.
create or replace function public.fn_agent_lead_states(uuid) returns table(states text[],source text)
 language sql as $$select array['TX','WI'],'test'::text$$;
insert into us_state_timezones values('TX'),('AR'),('AZ'),('DC');
do $$
declare seller agents; pack uuid; home uuid:=gen_random_uuid();
begin
  insert into profiles(id,state) values(home,'WI');
  insert into agents(profile_id) values(home) returning * into seller;
  insert into auth.users values(seller.user_id,now());
  insert into deals(agent_id) values(seller.id);
  insert into v_book_of_business select seller.id,st,'on_file',st||n
    from (values('AR',1),('AZ',2),('DC',3),('TX',4)) v(st,total)
    cross join lateral generate_series(1,total) n;
  update galaxy_operations.stock_written_states set refreshed_at=now()-interval '2 hours';
  insert into mat_lead_pool(phone10,state,tier,lead_age_days)
    select (6100000000+k*1000+n)::text,st,'A',age
    from (values(1,'AR',500,0),(2,'AZ',500,1),(3,'DC',500,2),(4,'TX',400,3),(5,'WI',200,4)) v(k,st,total,age)
    cross join lateral generate_series(1,total) n;
  assert galaxy_operations.stock_tick()=0;
  assert (select states=array['TX','WI','DC','AZ','AR'] and s.home='WI' from galaxy_operations.delivery_states(seller.id) s);
  assert galaxy_operations.stock_tick()=500;
  select bundle_id into pack from galaxy_operations.stock_control where agent_id=seller.id;
  assert (select count(*)=200 from lead_bundle_items where bundle_id=pack and state='WI');
  assert (select count(*)=300 from lead_bundle_items where bundle_id=pack and state='TX');
  assert galaxy_operations.stock_tick()=500;
  assert (select count(*)=400 from lead_bundle_items where bundle_id=pack and state='TX');
  assert (select count(*)=400 from lead_bundle_items where bundle_id=pack and state='DC');
end $$;

-- One protected policy, one protected person and one phone-linked identity.
-- A clean seller must still get all 500, including the next available numbers.
do $$
declare
  seller agents;
  pack uuid;
  n integer;
  policy_id uuid:=gen_random_uuid();
  person_id uuid:=gen_random_uuid();
begin
  update agents set is_inactive=true;
  update mat_lead_pool set dnc=true;
  insert into agents(display_name) values('Protected refill') returning * into seller;
  insert into auth.users values(seller.user_id,now());
  insert into deals(agent_id) values(seller.id);
  insert into policy_repost_holds values
    ('6205559901',public.repost_policy_key('QA-101042'),null,null),
    ('6205559902',null,date '1960-06-08',public.fn_carrier_name_key('Fixture Example')),
    ('6205559903',public.repost_policy_key('QA-303046'),null,null);
  insert into client_leads(id,phone_digits,policy_number,dob) values
    (policy_id,'6205550001','QA101042',null),
    (person_id,'6205550002',null,date '1960-06-08'),
    (gen_random_uuid(),'6205550003','QA303046',null);
  insert into mat_lead_pool(phone10,state,lead_id,first_name,last_name,lead_age_days,flags)
    select (6205550000+k)::text,'WI',case k when 1 then policy_id when 2 then person_id end,
           'Fixture','Example',k,case k when 4 then '{"policy_number":"QA101042"}'::jsonb
             when 5 then '{"replaced_phone10":"6205550003"}'::jsonb else '{}'::jsonb end
    from generate_series(1,505) k;
  n:=galaxy_operations.stock_tick();
  assert n=500,format('one held identity stopped the refill: %s delivered',n);
  select bundle_id into strict pack from galaxy_operations.stock_control
    where agent_id=seller.id and not blocked and added=500;
  assert (select count(*)=500 and min(phone10)='6205550006' and max(phone10)='6205550505'
          from lead_bundle_items where bundle_id=pack);
  assert not exists(select from lead_bundle_items where phone10 between '6205550001' and '6205550005');
end $$;

-- The licensed morning blend inserts directly, before the ordinary top-off.
-- Leave only one safe lead. The earlier fixture_live_protection trigger also
-- rejects a number that neither the snapshot nor the identity lookup knows.
create or replace function galaxy_operations.refill_book_protections()
returns table(held text[],released text[],sold uuid[],book_snapshot pg_snapshot)
language sql as $$select '{}'::text[],'{}'::text[],'{}'::uuid[],pg_current_snapshot()$$;
do $$
declare seller agents; n int;
begin
  insert into agents(display_name) values('Morning refill') returning * into seller;
  insert into auth.users values(seller.user_id,now());
  update mat_lead_pool set dnc=false,state='WI' where phone10='5550007400';
  insert into mat_lead_pool(phone10,state,lead_age_days) values('6205550600','WI',6);
  select leads_added into strict n from public.fn_grant_morning_leads(false,1,seller.id);
  assert n=1;
  assert exists(select from lead_bundle_items i join lead_bundle_grants g using(bundle_id)
    where g.user_id=seller.user_id and i.phone10='6205550600' and i.attrs @> '{"morning_batch":true}');
  assert not exists(select from lead_bundle_items where phone10='5550007400'
    or phone10 between '6205550001' and '6205550005');
  assert not has_function_privilege('authenticated',
    'galaxy_operations.insert_refill_batch(uuid,jsonb[],boolean,boolean)','execute');
  assert not has_function_privilege('anon',
    'galaxy_operations.insert_refill_batch(uuid,jsonb[],boolean,boolean)','execute');
end $$;

-- With a one-lead deficit the first two pages can both be protected.
-- Continue to a third candidate, and don't turn a refusal into a seller hold.
do $$
declare seller agents; pack uuid; n integer;
begin
  select * into strict seller from agents where display_name='Protected refill';
  select bundle_id into strict pack from galaxy_operations.stock_control where agent_id=seller.id;
  insert into mat_lead_pool(phone10,state,lead_age_days) values('6205550700','WI',7);
  n:=galaxy_operations.fill_standard_pack(pack,seller.user_id,1);
  assert n=1;
  assert exists(select from lead_bundle_items where bundle_id=pack and phone10='6205550700');
end $$;

-- Fail closed for other 23514 errors. Only the assignment guard's exact
-- protected-client refusal is recoverable.
alter table lead_bundle_items add constraint fixture_other_check check (phone10 <> '6205550999') not valid;
do $$
declare violated text;
begin
  perform galaxy_operations.insert_refill_batch(gen_random_uuid(),
    array['{"source":"marketing","phone10":"6205550999"}'::jsonb],false);
  raise exception 'Unrelated check violation was suppressed';
exception when check_violation then
  get stacked diagnostics violated=constraint_name;
  assert violated='fixture_other_check';
end $$;
