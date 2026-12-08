// Disposable PostgreSQL regression: Lead Manager reads the protected book from a
// snapshot, falls back to the live book when it is stale, and a drop that meets a
// hold newer than the snapshot refreshes and selects again.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-pool-hold-cache.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const previous = await readFile(new URL('supabase/migrations/20261204193000_lead_manager_hashed_holds.sql', root), 'utf8');
const migration = await readFile(new URL('supabase/migrations/20261208230000_lead_manager_hold_cache.sql', root), 'utf8');
const phone = n => String(n).padStart(10, '0');
const one = async (sql) => (await db.query(sql)).rows[0];
const phones = async (sql) => (await db.query(sql)).rows.map(r => r.phone10).sort();
try {
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema galaxy_operations; create schema cron;
 create table cron.jobs(name text primary key, schedule text, command text);
 create function cron.schedule(text,text,text) returns bigint language sql as $$
   insert into cron.jobs values($1,$2,$3) on conflict(name) do update set schedule=excluded.schedule, command=excluded.command returning 1::bigint$$;
 create table mat_lead_pool(rid bigint primary key,source text,lead_id uuid,phone10 text,first_name text,last_name text,email text,state text,age int,tier text,tags text,flags jsonb,lead_age_days int,under_9mo boolean);
 create table mat_lead_pool_slim(rid bigint primary key,source text,phone10 text,flag_true_dnc boolean,current_client boolean,needs_review boolean,replaced_phone10 text);
 create table policy_repost_blocked_phones(phone10 text);
 create table released_book_phones(phone10 text);
 create table galaxy_operations.reviewed_lead_imports(lead_id uuid,phone10 text);
 create function galaxy_operations.import_review_active(text,uuid,text,jsonb) returns boolean language sql as $$select true$$;
 create table lead_contact_dnc(phone10 text);
 create table lead_resale_ledger(phone10 text);
 create table lead_bundle_items(phone10 text primary key,removed_at timestamptz,id uuid not null default gen_random_uuid(),bundle_id uuid);
 create table policy_repost_blocked_items(item_id uuid);
 create table galaxy_operations.my_leads_blocked_items(item_id uuid primary key);
 create table v_recent_pending_policy_leads(lead_id uuid);
 create table v_recent_pending_policy_candidates as select m.source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,m.age,m.tier,m.tags,m.flags,m.lead_age_days,m.under_9mo,false true_dnc,false current_client,false needs_review,false already_sold,false in_bundle from mat_lead_pool m;
 create table galaxy_operations.my_leads_released_phones(phone10 text primary key);
 create table galaxy_operations.my_leads_book_snapshot(only_row boolean primary key default true,refreshed_at timestamptz not null);
 create function galaxy_operations.refresh_my_leads_book_snapshot() returns timestamptz language plpgsql as $$
 begin
   delete from galaxy_operations.my_leads_released_phones;
   insert into galaxy_operations.my_leads_released_phones select distinct phone10 from public.released_book_phones where phone10 is not null;
   delete from galaxy_operations.my_leads_blocked_items;
   insert into galaxy_operations.my_leads_blocked_items select distinct item_id from public.policy_repost_blocked_items where item_id is not null;
   insert into galaxy_operations.my_leads_book_snapshot values(true,clock_timestamp()) on conflict(only_row) do update set refreshed_at=excluded.refreshed_at;
   return clock_timestamp();
 end $$;
 insert into mat_lead_pool select g,'marketing',md5(g::text)::uuid,lpad(g::text,10,'0'),'Fixture','Lead',null,'AZ',40,'A',null,'{}',100,true from generate_series(1,400) g;
 insert into mat_lead_pool_slim select rid,source,phone10,false,false,false,null from mat_lead_pool;
 insert into policy_repost_blocked_phones select lpad(g::text,10,'0') from generate_series(1,50) g;
 insert into policy_repost_blocked_phones values(null);
 update mat_lead_pool set flags='{"replaced_phone10":"0000000001"}' where rid=51;
 update mat_lead_pool_slim set replaced_phone10='0000000001' where rid=51;
 update mat_lead_pool_slim set current_client=true where rid in(60,61);
 insert into released_book_phones values('0000000061'),(null);
 select galaxy_operations.refresh_my_leads_book_snapshot();

 -- Stand-ins for the installed functions: the same reads and the same drop loop.
 create function public.lead_pool_preview_candidates(p_source text,p_filters jsonb) returns table(phone10 text,current_client boolean)
 language plpgsql stable security definer set search_path to 'public' as $fn$
 begin
   return query select s.phone10,
     s.current_client and s.phone10 not in (select release.phone10 from public.released_book_phones release)
   from public.mat_lead_pool_slim s
   where s.source=p_source and s.phone10 not in (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null)
     and not exists (select 1 from public.policy_repost_blocked_phones h where h.phone10=s.replaced_phone10);
 end $fn$;
 create function public.guard_items() returns trigger language plpgsql as $$
 begin
   if exists(select 1 from public.policy_repost_blocked_phones h where h.phone10=new.phone10) then
     raise exception 'This client is protected from lead assignment.' using errcode='23514';
   end if;
   return new;
 end $$;
 create trigger guard_items before insert on lead_bundle_items for each row execute function public.guard_items();
 create function public.lead_pool_assign(p_source text,p_filters jsonb,p_limit integer,p_agent_user_id uuid,p_name text default null,p_note text default null) returns jsonb
 language plpgsql security definer set search_path to 'public' as $fn$
 declare v_n int;
   v_proposed integer;
 begin
   for v_collision_attempt in 1..3 loop
     with proposed as materialized (
       select c.phone10 from public.lead_pool_preview_candidates(p_source,p_filters) c
       where not c.current_client and not exists(select 1 from public.lead_bundle_items i where i.phone10=c.phone10 and i.removed_at is null)
       order by c.phone10 limit p_limit
     ), written as (
       insert into public.lead_bundle_items(phone10) select phone10 from proposed
       on conflict (phone10) do nothing returning 1
     )
     select (select count(*) from written),(select count(*) from proposed) into v_n,v_proposed;
     exit when v_n>0 or v_proposed=0;
   end loop;
   return jsonb_build_object('items',v_n);
 end $fn$;
 create function public.lead_bundle_items_manage(p_bundle uuid) returns jsonb
 language plpgsql stable security definer set search_path to 'public' as $fn$
 declare v jsonb;
 begin
   select coalesce(jsonb_agg(i.phone10 order by i.phone10),'[]') into v from public.lead_bundle_items i
   where i.bundle_id = p_bundle and i.removed_at is null and i.id not in (select item_id from public.policy_repost_blocked_items);
   return v;
 end $fn$;
 create function public.lead_bundle_export_detail(p_bundle uuid) returns jsonb
 language plpgsql stable security definer set search_path to 'public' as $fn$
 declare v jsonb;
 begin
   select coalesce(jsonb_agg(jsonb_build_object('phone10',i.phone10,'client',exists(select 1 from public.mat_lead_pool_slim m
     where m.phone10=i.phone10 and m.current_client and m.phone10 not in (select release.phone10 from public.released_book_phones release))) order by i.phone10),'[]') into v
   from public.lead_bundle_items i
   where i.bundle_id=p_bundle and i.removed_at is null and i.id not in (select item_id from public.policy_repost_blocked_items);
   return v;
 end $fn$;
 `);
 await db.exec(previous.slice(previous.indexOf('create or replace view public.cached_book_lead_candidates')));
 await db.exec(`create view public.v_lead_pool_candidate_base with (security_invoker=true) as
   with released as materialized (select release.phone10 from public.released_book_phones release)
   select c.source,c.lead_id,c.phone10,c.first_name,c.last_name,c.email,c.state,c.age,c.tier,c.tags,
     case when r.phone10 is null then c.flags else c.flags || '{"current_client": false, "policy_standing": "unverified"}'::jsonb end as flags,
     c.lead_age_days,c.under_9mo,c.true_dnc,c.current_client and r.phone10 is null as current_client,c.needs_review,c.already_sold,c.in_bundle
   from public.cached_book_lead_candidates c left join released r on c.current_client and r.phone10=c.phone10`);
 const rows = 'select * from v_lead_pool_candidate_base order by phone10';
 const baseline = (await db.query(rows)).rows;
 const previewBaseline = (await db.query("select * from lead_pool_preview_candidates('marketing','{}') order by 1")).rows;

 await db.exec(migration);
 await db.exec(migration);
 assert.deepEqual((await db.query(rows)).rows, baseline, 'Every field matches the released view while the snapshot is fresh');
 const previewAfter = (await db.query("select * from lead_pool_preview_candidates('marketing','{}') order by 1")).rows;
 const others = list => list.filter(r => r.phone10 !== phone(60));
 assert.deepEqual(others(previewAfter), others(previewBaseline), 'The preview read matches');
 // A null phone in the live release list made "not in" unknown for every unreleased client.
 // The snapshot holds no null phone: the client is still withheld, and is now counted as a client.
 assert.equal(previewBaseline.find(r => r.phone10 === phone(60)).current_client, null, 'Before: an unreleased client read as unknown');
 assert.equal(previewAfter.find(r => r.phone10 === phone(60)).current_client, true, 'After: an unreleased client reads as a client');
 assert.equal(baseline.length, 349, '50 held phones and one held alias stay out of the pool');
 assert.equal(baseline.find(r => r.phone10 === phone(60)).current_client, true, 'A current client stays protected');
 assert.equal(baseline.find(r => r.phone10 === phone(61)).current_client, false, 'A released phone is assignable');

 const preview = (await one("select pg_get_functiondef('public.lead_pool_preview_candidates(text,jsonb)'::regprocedure) d")).d;
 assert(!preview.includes('public.policy_repost_blocked_phones') && !preview.includes('public.released_book_phones'), 'The preview no longer reads the whole book');
 assert.equal(preview.split('galaxy_operations.lead_pool_held_phones_current').length - 1, 2, 'Both hold reads moved');
 const assign = (await one("select pg_get_functiondef('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)'::regprocedure) d")).d;
 assert.equal(assign.split('v_reread boolean').length - 1, 1, 'A second run does not patch the drop twice');
 for (const view of ['public.cached_book_lead_candidates', 'public.v_lead_pool_candidate_base',
   'galaxy_operations.lead_pool_held_phones_current', 'galaxy_operations.lead_pool_released_phones_current']) {
   assert((await one(`select reloptions from pg_class where oid='${view}'::regclass`)).reloptions.includes('security_invoker=true'), `${view} keeps invoker security`);
 }
 for (const relation of ['lead_pool_held_phones', 'lead_pool_hold_snapshot', 'lead_pool_held_phones_current', 'lead_pool_released_phones_current']) {
   for (const role of ['anon', 'authenticated']) {
     assert.equal((await one(`select has_table_privilege('${role}','galaxy_operations.${relation}','select') ok`)).ok, false, `${role} cannot read ${relation}`);
   }
 }
 assert.equal((await one("select count(*)::int n from cron.jobs where name='galaxy-lead-pool-hold-snapshot'")).n, 1, 'The refresh is scheduled once');

 // A hold newer than the snapshot: the preview still lists the lead, the drop does not deliver it.
 await db.exec(`insert into policy_repost_blocked_phones values('${phone(70)}')`);
 assert((await phones(rows)).includes(phone(70)), 'The snapshot is read until it is refreshed');
 const drop = await one("select public.lead_pool_assign('marketing','{}',30,gen_random_uuid()) r");
 assert.equal(drop.r.items, 30, 'The drop selected again after reading the live book');
 const delivered = await phones('select phone10 from lead_bundle_items');
 assert(!delivered.includes(phone(70)), 'The newly held client was not delivered');
 assert.equal((await one(`select count(*)::int n from galaxy_operations.lead_pool_held_phones where phone10='${phone(70)}'`)).n, 1, 'The failed attempt refreshed the snapshot');
 assert(!(await phones(rows)).includes(phone(70)), 'The pool hides the client after the refresh');

 // Opening a pack reads the same snapshot of held items.
 const pack = '11111111-1111-4111-8111-111111111111';
 await db.exec(`insert into lead_bundle_items(phone10,bundle_id) values('${phone(300)}','${pack}'),('${phone(301)}','${pack}')`);
 const manage = async () => (await one(`select public.lead_bundle_items_manage('${pack}') r`)).r;
 const detail = async () => (await one(`select public.lead_bundle_export_detail('${pack}') r`)).r.map(x => x.phone10);
 assert.deepEqual(await manage(), [phone(300), phone(301)], 'The pack lists both leads');
 await db.exec(`insert into policy_repost_blocked_items select id from lead_bundle_items where phone10='${phone(301)}'`);
 assert.deepEqual(await manage(), [phone(300), phone(301)], 'Fresh snapshot: unchanged until the refresh');
 await db.exec('select galaxy_operations.refresh_my_leads_book_snapshot()');
 assert.deepEqual(await manage(), [phone(300)], 'After the refresh the held item leaves the pack list');
 assert.deepEqual(await detail(), [phone(300)], 'and the pack detail');
 assert((await one("select proconfig from pg_proc where oid='public.lead_bundle_export_detail(uuid)'::regprocedure")).proconfig.includes('statement_timeout=30s'), 'A full pack has thirty seconds to build its detail');

 // A hold the guard still refuses after the reread is reported, not retried forever.
 await db.exec(`create or replace function public.guard_items() returns trigger language plpgsql as $$
   begin if new.phone10='${phone(90)}' then raise exception 'This client is protected from lead assignment.' using errcode='23514'; end if; return new; end $$`);
 await assert.rejects(db.query("select public.lead_pool_assign('marketing','{}',30,gen_random_uuid())"), /protected from lead assignment/, 'A lasting refusal reaches the caller');

 // A stopped refresh: both lists come from the live book again.
 await db.exec(`insert into policy_repost_blocked_phones values('${phone(120)}'); insert into released_book_phones values('${phone(60)}');
   delete from policy_repost_blocked_items`);
 assert((await phones(rows)).includes(phone(120)), 'Fresh snapshot: not applied yet');
 assert.deepEqual(await manage(), [phone(300)], 'Fresh snapshot: the pack list still hides the item');
 await db.exec(`update galaxy_operations.lead_pool_hold_snapshot set refreshed_at=now()-interval '16 minutes';
   update galaxy_operations.my_leads_book_snapshot set refreshed_at=now()-interval '16 minutes'`);
 const stale = (await db.query(rows)).rows;
 assert(!stale.some(r => r.phone10 === phone(120)), 'Stale snapshot: the live hold applies at once');
 assert.equal(stale.find(r => r.phone10 === phone(60)).current_client, false, 'Stale snapshot: the live release applies at once');
 assert.deepEqual(await manage(), [phone(300), phone(301)], 'Stale snapshot: the pack list reads the live book');
 assert.deepEqual(await detail(), [phone(300), phone(301)], 'Stale snapshot: so does the pack detail');
 await db.exec('delete from galaxy_operations.lead_pool_hold_snapshot');
 assert(!(await phones(rows)).includes(phone(120)), 'No snapshot at all reads the live book');

 // A changed function is left alone and the migration stops.
 await db.exec(`create or replace function public.lead_pool_preview_candidates(p_source text,p_filters jsonb) returns table(phone10 text,current_client boolean)
   language sql stable as $$select s.phone10,false from public.mat_lead_pool_slim s where s.phone10 not in (select phone10 from public.policy_repost_blocked_phones)$$`);
 await assert.rejects(db.exec(migration), /Unrecognized public\.lead_pool_preview_candidates/, 'An unexpected definition aborts the migration');
 console.log(`PASS: full-row parity for ${baseline.length} rows; snapshot read, live fallback when stale or missing, drop rereads and reselects on a newer hold, lasting refusals surface, pack list and detail, invoker security, no anon or signed-in access, idempotence, changed-definition abort`);
} finally { await db.close(); }
