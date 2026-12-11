// Disposable PostgreSQL regression: where each posted deal's client came from (a pack we handed the
// agent, another lead of ours, or no lead of ours), and what that does to the 200-lead rule and the board.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-deal-lead-origin.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = (name) => readFile(new URL(`supabase/migrations/${name}`, root), 'utf8');
const base = await read('20261209061317_lead_scoreboard_and_waste_rule.sql');
const originFile = (await readdir(new URL('supabase/migrations/', root))).find(f => f.endsWith('_deal_lead_origin.sql'));
const migration = await read(originFile);
const one = async (sql) => (await db.query(sql)).rows[0];
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
// 1 sells from their own pack, 2 sells only outside leads, 3 mixed bag of matches, 4 other caller, 9 owner
const [PACK, OUTSIDE, MIXED, OTHER, OWNER] = [1, 2, 3, 4, 9].map(uid);
try {
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema galaxy_operations; create schema cron; create schema auth;
  create table cron.job(jobname text primary key, schedule text, command text);
  create function cron.schedule(text,text,text) returns bigint language sql as $$
    insert into cron.job values($1,$2,$3) on conflict(jobname) do update set schedule=excluded.schedule, command=excluded.command returning 1::bigint$$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create type public.app_role as enum ('admin','agent');
  create table public.user_roles(user_id uuid, role public.app_role);
  create function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable as
    $$ select exists(select 1 from public.user_roles r where r.user_id=_user_id and r.role=_role) $$;
  create table public.call_access_grants(user_id uuid primary key);
  create function public.can_view_sold_calls() returns boolean language sql stable as
    $$ select public.has_role(auth.uid(),'admin') or exists(select 1 from public.call_access_grants g where g.user_id=auth.uid()) $$;
  create table public.agents(id uuid primary key default gen_random_uuid(), user_id uuid, display_name text, canonical_agent_id uuid, created_at timestamptz default now());
  create table public.deals(id uuid primary key default gen_random_uuid(), agent_id uuid, posted_at timestamptz, created_at timestamptz default now(),
    duplicate_of_deal_id uuid, client_phone text, client_first_name text, client_last_name text, tag text);
  create table public.lead_bundles(id uuid primary key default gen_random_uuid(), archived_at timestamptz);
  create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_at timestamptz default now() - interval '20 days', revoked_at timestamptz, revoked_by uuid);
  create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, phone10 text, first_name text, last_name text,
    status text default 'new', status_at timestamptz, status_by uuid, removed_at timestamptz);
  create table public.lead_bundle_events(id bigserial primary key, bundle_id uuid, item_id uuid, user_id uuid, actor uuid, action text, detail jsonb, at timestamptz default now());
  create table public.lead_agent_holds(id uuid primary key default gen_random_uuid(), user_id uuid, held_at timestamptz default now(), held_by uuid, reason text, lifted_at timestamptz, lifted_by uuid);
  create unique index lead_agent_holds_one_open on public.lead_agent_holds(user_id) where lifted_at is null;
  create table public.readymode_dialer_calls(id bigserial primary key, agent_id uuid, lead_phone10 text, lead_first_name text, lead_last_name text, call_started_at timestamptz);
  create table public.readymode_leads(rm_lead_id bigserial primary key, phone10 text);
  create table public.client_leads(id bigserial primary key, phone_digits text);
  create table public.client_leads_age_out(id bigserial primary key, phone_digits text);
  insert into public.user_roles values('${OWNER}','admin');
  insert into public.agents(user_id, display_name) select ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, 'Agent '||g from unnest(array[1,2,3,4,9]) g;
  -- a pack per person: 200 leads worked two days ago, each with a phone and a name
  create function pg_temp.pack(p_user uuid, p_tag text) returns uuid language plpgsql as $$
  declare b uuid; begin
    insert into public.lead_bundles default values returning id into b;
    insert into public.lead_bundle_grants(bundle_id, user_id) values(b, p_user);
    insert into public.lead_bundle_items(bundle_id, phone10, first_name, last_name, status, status_at, status_by)
      select b, p_tag || lpad(g::text, 7, '0'), 'First' || g, 'Of' || p_tag, 'no_answer', now() - interval '2 days', p_user from generate_series(1, 200) g;
    return b; end $$;
  select pg_temp.pack('${PACK}', '111'), pg_temp.pack('${OUTSIDE}', '222'), pg_temp.pack('${MIXED}', '333');
  create function pg_temp.deal(p_user uuid, p_tag text, p_phone text, p_first text, p_last text, p_ago interval default '1 day') returns void language sql as $$
    insert into public.deals(agent_id, posted_at, client_phone, client_first_name, client_last_name, tag)
    select a.id, now() - p_ago, p_phone, p_first, p_last, p_tag from public.agents a where a.user_id = p_user $$;
  -- sold yesterday out of their own pack, the phone typed the way people type it
  select pg_temp.deal('${PACK}', 'own pack', '+1 (111) 000-0007', 'Typed', 'Differently');
  -- four sales yesterday, none of them a lead of ours
  select pg_temp.deal('${OUTSIDE}', 'outside ' || g, '9995550' || lpad(g::text, 3, '0'), 'Bought', 'Elsewhere' || g) from generate_series(1, 4) g;
  -- every other kind of trace
  select pg_temp.deal('${MIXED}', 'pack name', '7770000001', ' first9 ', 'OF333');
  select pg_temp.deal('${MIXED}', 'another pack', '1110000050', 'A', 'B');
  select pg_temp.deal('${MIXED}', 'dialer call', '4440000001', 'A', 'B');
  select pg_temp.deal('${MIXED}', 'dialer list', '4440000002', 'A', 'B');
  select pg_temp.deal('${MIXED}', 'lead book', '4440000003', 'A', 'B');
  select pg_temp.deal('${MIXED}', 'aged book', '4440000004', 'A', 'B');
  select pg_temp.deal('${MIXED}', 'call name', '7770000002', 'Called', 'Byme');
  select pg_temp.deal('${MIXED}', 'name called by someone else', '7770000003', 'Called', 'Bythem');
  select pg_temp.deal('${MIXED}', 'nothing to match', null, null, 'Onlylast');
  select pg_temp.deal('${MIXED}', 'late call', '7770000004', 'Late', 'Sync');
  insert into public.readymode_dialer_calls(agent_id, lead_phone10, lead_first_name, lead_last_name, call_started_at)
    select a.id, '4440000001', 'x', 'y', now() - interval '40 days' from public.agents a where a.user_id='${OTHER}';
  insert into public.readymode_dialer_calls(agent_id, lead_phone10, lead_first_name, lead_last_name, call_started_at)
    select a.id, '8880000001', 'CALLED', 'byme', now() - interval '3 days' from public.agents a where a.user_id='${MIXED}';
  insert into public.readymode_dialer_calls(agent_id, lead_phone10, lead_first_name, lead_last_name, call_started_at)
    select a.id, '8880000002', 'Called', 'Bythem', now() - interval '3 days' from public.agents a where a.user_id='${OTHER}';
  insert into public.readymode_leads(phone10) values('4440000002');
  insert into public.client_leads(phone_digits) values('4440000003');
  insert into public.client_leads_age_out(phone_digits) values('4440000004');
  `);
  await db.exec(base);
  await db.exec(migration);

  const origin = async (tag) => one(`select o.origin, o.matched_by from galaxy_operations.deal_lead_origin o join public.deals d on d.id=o.deal_id where d.tag='${tag}'`);
  assert.deepEqual(await origin('own pack'), { origin: 'pack', matched_by: 'pack phone' });
  assert.deepEqual(await origin('pack name'), { origin: 'pack', matched_by: 'pack name' }, 'a different phone, the same person from their pack');
  assert.deepEqual(await origin('another pack'), { origin: 'ours', matched_by: 'another pack' });
  assert.deepEqual(await origin('dialer call'), { origin: 'ours', matched_by: 'dialer call' });
  assert.deepEqual(await origin('dialer list'), { origin: 'ours', matched_by: 'dialer list' });
  assert.deepEqual(await origin('lead book'), { origin: 'ours', matched_by: 'lead book' });
  assert.deepEqual(await origin('aged book'), { origin: 'ours', matched_by: 'lead book' });
  assert.deepEqual(await origin('call name'), { origin: 'ours', matched_by: 'call name' }, 'this agent called that name on our dialer');
  assert.equal((await origin('name called by someone else')).origin, 'outside', 'a name another agent called proves nothing');
  assert.equal((await origin('nothing to match')).origin, 'unknown', 'no phone and half a name is not judged outside');
  assert.equal((await origin('outside 1')).origin, 'outside');
  assert.equal((await origin('late call')).origin, 'outside');

  // the call log lands after the deal: the next check finds it
  await db.exec(`insert into public.readymode_dialer_calls(agent_id, lead_phone10, call_started_at) select a.id, '7770000004', now() from public.agents a where a.user_id='${OTHER}'`);
  await db.exec(`select galaxy_operations.deal_lead_origin_refresh()`);
  assert.deepEqual(await origin('late call'), { origin: 'ours', matched_by: 'dialer call' });
  // a duplicate is never judged
  await db.exec(`insert into public.deals(agent_id, posted_at, client_phone, duplicate_of_deal_id, tag) select a.id, now(), '9990001111', gen_random_uuid(), 'dup' from public.agents a where a.user_id='${OUTSIDE}'`);
  await db.exec(`select galaxy_operations.deal_lead_origin_refresh()`);
  assert.equal(await origin('dup'), undefined);

  // the rule: only a sale from our leads restarts the count and protects for three days
  const card = async (u) => one(`select * from galaxy_operations.lead_scorecard() where user_id='${u}'`);
  assert.equal((await card(PACK)).worked_since, 0, 'sold from their pack yesterday: the count starts over');
  assert.equal((await card(OUTSIDE)).worked_since, 200, 'four outside sales yesterday do not restart the count');
  assert.equal((await card(OUTSIDE)).last_sale_at, null);
  assert.equal((await card(OUTSIDE)).sales, 4, 'the posted-sales total still counts every deal');
  const dry = (await one(`select galaxy_operations.lead_waste_sweep(true) as r`)).r;
  assert.deepEqual(dry.cut.map(c => c.user_id), [OUTSIDE], 'the outside seller is over the line; the others sold our leads within three days');

  // a deal nobody has judged yet counts as ours until the next check
  await db.exec(`select pg_temp.deal('${OUTSIDE}', 'unjudged', '9995559999', 'Not', 'Yet', '1 hour')`);
  assert.equal((await card(OUTSIDE)).worked_since, 0);
  await db.exec(`select galaxy_operations.deal_lead_origin_refresh()`);
  assert.equal((await card(OUTSIDE)).worked_since, 200);

  // the board
  await db.exec(`select set_config('test.uid','${OWNER}',false)`);
  const board = (await one(`select public.lead_scoreboard() as r`)).r;
  const row = (u) => board.find(r => r.user_id === u);
  assert.equal(row(OUTSIDE).verdict, 'waste', 'over the limit beats the outside flag');
  assert.equal(row(OUTSIDE).sales_outside, 5); assert.equal(row(OUTSIDE).sales_ours, 0); assert.equal(row(OUTSIDE).leads_per_sale, null);
  assert.equal(row(PACK).sales_pack, 1); assert.equal(row(PACK).sales_ours, 1); assert.equal(row(PACK).sales_outside, 0);
  assert.equal(row(PACK).leads_per_sale, 200); assert.equal(row(PACK).verdict, 'ok');
  assert.equal(row(MIXED).sales_pack, 1); assert.equal(row(MIXED).sales_ours, 9, 'one from the pack, seven other leads of ours, and the one nobody can judge');
  assert.equal(row(MIXED).sales_outside, 1);
  // under the limit, three outside sales and none from ours: flagged
  await db.exec(`update public.lead_bundle_items set status='new', status_at=null, status_by=null where bundle_id in (select bundle_id from public.lead_bundle_grants where user_id='${OUTSIDE}')`);
  const flagged = (await one(`select public.lead_scoreboard() as r`)).r.find(r => r.user_id === OUTSIDE);
  assert.equal(flagged.verdict, 'outside');
  assert.equal((await one(`select public.lead_scoreboard() as r`)).r[0].user_id, OUTSIDE, 'outside sellers sort to the top when nobody is over the limit');

  // the sweep judges first, then cuts with a reason that says which sales count
  await db.exec(`update public.lead_bundle_items set status='no_answer', status_at=now(), status_by='${OUTSIDE}' where bundle_id in (select bundle_id from public.lead_bundle_grants where user_id='${OUTSIDE}')`);
  await db.exec(`select pg_temp.deal('${OUTSIDE}', 'posted a minute ago', '9995558888', 'Just', 'Now', '1 minute')`);
  await db.exec(`update public.lead_bundle_items set status_at = now() + interval '1 minute' where status_by='${OUTSIDE}'`);
  const sweep = (await one(`select galaxy_operations.lead_waste_sweep() as r`)).r;
  assert.deepEqual(sweep.cut.map(c => c.user_id), [OUTSIDE]);
  assert.equal((await origin('posted a minute ago')).origin, 'outside');
  assert.match((await one(`select reason from public.lead_agent_holds where user_id='${OUTSIDE}' and lifted_at is null`)).reason, /200 leads worked since the last sale from our leads, no sale/);
  assert.equal((await card(PACK)).live, 200, 'the agent selling our leads keeps theirs');

  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege('${role}','galaxy_operations.deal_lead_origin_refresh(integer,integer)','execute') as ok`)).ok, false);
    assert.equal((await one(`select has_table_privilege('${role}','galaxy_operations.deal_lead_origin','select') as ok`)).ok, false);
  }
  await db.exec(`select set_config('test.uid','${PACK}',false)`);
  await assert.rejects(db.query(`select public.lead_scoreboard()`), /Admins only/);
  const before = (await one(`select count(*)::int n from galaxy_operations.deal_lead_origin`)).n;
  await db.exec(migration);
  assert.equal((await one(`select count(*)::int n from galaxy_operations.deal_lead_origin`)).n, before, 'applying it again keeps the record');
  console.log('PASS: deals matched to our leads by phone and name, outside sales counted apart, the rule and the board follow sales from our leads.');
} finally { await db.close(); }
