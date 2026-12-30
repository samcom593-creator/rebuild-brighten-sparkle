// Disposable PostgreSQL regression: deal proof. The carrier's record is proof, a ten-minute call on our
// dialer is evidence, anything else is a post nobody can check. Owner only.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-deal-proof.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const file = (await readdir(new URL('supabase/migrations/', root))).find(f => f.endsWith('_deal_proof.sql'));
const migration = await readFile(new URL(`supabase/migrations/${file}`, root), 'utf8');
const one = async (sql) => (await db.query(sql)).rows[0];
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [A1, A2, OWNER, AGENT_USER] = [1, 2, 9, 5].map(uid);
try {
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema galaxy_operations; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create type public.app_role as enum ('admin','agent');
  create table public.user_roles(user_id uuid, role public.app_role);
  create function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable as
    $$ select exists(select 1 from public.user_roles r where r.user_id=_user_id and r.role=_role) $$;
  insert into public.user_roles values('${OWNER}','admin');
  create table public.deals(id uuid primary key default gen_random_uuid(), tag text, posted_at timestamptz, created_at timestamptz default now(),
    client_phone text, duplicate_of_deal_id uuid);
  create table public.readymode_dialer_calls(id bigserial primary key, lead_phone10 text, call_started_at timestamptz, duration_seconds integer);
  create table galaxy_operations.deal_lead_origin(deal_id uuid primary key, origin text);
  -- stand-in for the carrier records tracker: same columns, fed from a table
  create table public.tracker(deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date,
    annual_premium numeric, state text, reason text, written_under text, other_poster text, carrier_number text, bucket text);
  create function public.carrier_coverage_rows(p_days integer default 60, p_agent uuid default null)
  returns table(deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date, annual_premium numeric,
    state text, reason text, written_under text, other_poster text, carrier_number text, bucket text)
  language sql stable as $$ select * from public.tracker t where t.posted_on >= current_date - p_days $$;
  create function pg_temp.post(p_tag text, p_agent uuid, p_name text, p_state text, p_reason text, p_ap numeric, p_phone text default null,
                               p_days integer default 5, p_origin text default 'outside') returns void language plpgsql as $$
  declare d uuid; begin
    insert into public.deals(tag, posted_at, client_phone) values(p_tag, now() - make_interval(days => p_days), p_phone) returning id into d;
    insert into public.tracker(deal_id, agent_id, agent_name, client, carrier, policy_number, posted_on, annual_premium, state, reason)
      values(d, p_agent, p_name, 'Client ' || p_tag, 'Ethos', 'E' || p_tag, current_date - p_days, p_ap, p_state, p_reason);
    if p_origin is not null then insert into galaxy_operations.deal_lead_origin values(d, p_origin); end if;
  end $$;
  select pg_temp.post('on file', '${A1}', 'One', 'on_file', null, 1000);
  select pg_temp.post('other code', '${A1}', 'One', 'other_code', null, 1000);
  select pg_temp.post('mistyped', '${A1}', 'One', 'missing', 'number_mistyped', 1000);
  select pg_temp.post('under another code', '${A1}', 'One', 'missing', 'match_other_code', 1000);
  select pg_temp.post('too new', '${A1}', 'One', 'missing', 'too_new', 1000, null, 1);
  select pg_temp.post('not listed', '${A1}', 'One', 'missing', 'not_listed', 2500, '(555) 010-0001');
  select pg_temp.post('talked', '${A1}', 'One', 'missing', 'no_writing_code', 1500, '555-010-0002', 5, 'pack');
  select pg_temp.post('short call', '${A2}', 'Two', 'missing', 'no_writing_code', 700, '5550100003');
  select pg_temp.post('old call', '${A2}', 'Two', 'no_feed', 'no_feed', 900, '5550100004');
  select pg_temp.post('never judged', '${A2}', 'Two', 'missing', 'no_policy_number', 300, null, 5, null);
  select pg_temp.post('twice', '${A2}', 'Two', 'missing', 'same_sale_other_post', 400);
  select pg_temp.post('duplicate', '${A2}', 'Two', 'missing', 'not_listed', 9999);
  update public.deals set duplicate_of_deal_id = gen_random_uuid() where tag = 'duplicate';
  insert into public.readymode_dialer_calls(lead_phone10, call_started_at, duration_seconds) values
    ('5550100002', now() - interval '6 days', 1500), ('5550100002', now() - interval '6 days', 40),
    ('5550100003', now() - interval '6 days', 599),
    ('5550100004', now() - interval '40 days', 3000);
  `);
  await db.exec(migration);

  const row = async (tag) => one(`select r.proof, r.why, r.lead_origin, r.talk_seconds from galaxy_operations.deal_proof_rows(30) r join public.deals d on d.id=r.deal_id where d.tag='${tag}'`);
  assert.deepEqual(await row('on file'), { proof: 'carrier', why: null, lead_origin: 'outside', talk_seconds: 0 });
  assert.equal((await row('other code')).proof, 'carrier', 'the carrier lists it under another code');
  assert.deepEqual([(await row('mistyped')).proof, (await row('mistyped')).why], ['carrier', null], 'the carrier lists it under another number');
  assert.equal((await row('under another code')).proof, 'carrier');
  assert.equal((await row('too new')).proof, 'waiting', 'two days is not enough for the carrier to list it');
  assert.deepEqual(await row('not listed'), { proof: 'none', why: 'not_listed', lead_origin: 'outside', talk_seconds: 0 });
  assert.deepEqual(await row('talked'), { proof: 'call', why: 'no_writing_code', lead_origin: 'pack', talk_seconds: 1500 }, 'the longest call counts');
  assert.equal((await row('short call')).proof, 'none', 'under ten minutes is not a sales call');
  assert.equal((await row('old call')).proof, 'none', 'a call six weeks before the post is not this sale');
  assert.deepEqual(await row('never judged'), { proof: 'none', why: 'no_policy_number', lead_origin: 'unknown', talk_seconds: 0 });
  assert.equal((await row('twice')).why, 'same_sale_other_post');
  assert.equal(await row('duplicate'), undefined, 'a duplicate post is not counted');

  await db.exec(`select set_config('test.uid','${OWNER}',false)`);
  const p = (await one(`select public.owner_deal_proof(30) as r`)).r;
  assert.deepEqual(p.totals, { deals: 11, on_record: 4, talked: 1, no_proof: 5, waiting: 1, no_proof_ap: 4800, posted_ap: 11300 });
  assert.deepEqual(p.agents.map(a => [a.name, a.deals, a.on_record, a.talked, a.no_proof, a.waiting, Number(a.no_proof_ap)]),
    [['One', 7, 4, 1, 1, 1, 2500], ['Two', 4, 0, 0, 4, 0, 2300]], 'the most unproven premium first');
  assert.equal(p.deals.length, 6, 'every deal with no proof or a call only, none that the carrier lists');
  assert.ok(p.deals.every(d => ['none', 'call'].includes(d.proof)));
  assert.equal((await one(`select public.owner_deal_proof(1) as r`)).r.days, 7, 'the window never shrinks below a week');

  await db.exec(`select set_config('test.uid','${AGENT_USER}',false)`);
  await assert.rejects(db.query(`select public.owner_deal_proof(30)`), /not allowed/, 'an agent cannot read it');
  await db.exec(`select set_config('test.uid','',false)`);
  await assert.rejects(db.query(`select public.owner_deal_proof(30)`), /not allowed/, 'nor can a signed-out caller');
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege('${role}','galaxy_operations.deal_proof_rows(integer)','execute') as ok`)).ok, false);
  }
  assert.equal((await one(`select has_function_privilege('anon','public.owner_deal_proof(integer)','execute') as ok`)).ok, false);
  await db.exec(migration);
  console.log('PASS: deal proof: carrier record, call evidence, no proof, too new, duplicates out, owner only.');
} finally { await db.close(); }
