// Disposable PostgreSQL regression: one agent on lead review must not stop the performance bot for everyone.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-perf-bot-lead-review.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = await readdir(dir);
const read = suffix => readFile(new URL(files.find(f => f.endsWith(suffix)), dir), 'utf8');
const old = await read('_perf_bot.sql');
const start = old.indexOf('create or replace function public.fn_perf_return_deals_to_leads');
const oldFn = old.slice(start, old.indexOf('end $$;', start) + 7);
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [HELD, OK, HAS_GRANT] = [1, 2, 3].map(uid);
const db = new PGlite();
const rows = async sql => (await db.query(sql)).rows;
const run = async () => (await rows('select public.fn_perf_return_deals_to_leads(false) r'))[0].r;
const returned = async () => (await rows('select agent_id from deal_lead_returns order by 1')).map(r => r.agent_id);
try {
  await db.exec(`
  create schema galaxy_operations;
  create table system_settings(key text, value text);
  create table agents(id uuid primary key, user_id uuid, display_name text, paused boolean default false);
  create table deals(id uuid primary key, client_first_name text, client_last_name text, p10 text);
  create function perf_deal_facts() returns table(deal_id uuid, canonical_agent_id uuid, annual_premium numeric, policy_grade text, posted_date date, p10 text, source text)
    language sql as $$ select id, id, 1200::numeric, 'blank', current_date - 30, p10, 'apex_native' from deals order by id $$;
  create table lead_bundles(id uuid primary key default gen_random_uuid(), name text, format text, criteria jsonb, note text, archived_at timestamptz);
  create table lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, note text, revoked_at timestamptz);
  create table lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, phone10 text, first_name text, last_name text, source_kind text, status text, status_note text, removed_at timestamptz);
  create unique index on lead_bundle_items(phone10) where removed_at is null;
  create table deal_lead_returns(deal_id uuid primary key, agent_id uuid, bundle_id uuid, item_id uuid, policy_grade text, annual_premium numeric, outcome text);
  create function galaxy_operations.lead_recipient_available(p uuid) returns boolean language sql stable as $$ select exists(select 1 from public.agents where user_id=p and not paused) $$;
  create function galaxy_operations.guard() returns trigger language plpgsql as $$ begin
    if not galaxy_operations.lead_recipient_available(new.user_id) then raise exception 'This agent is no longer eligible for new leads. Choose an active agent.' using errcode='22023'; end if;
    return new; end $$;
  create trigger guard before insert on lead_bundle_grants for each row execute function galaxy_operations.guard();
  insert into agents select ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, 'Agent '||g from generate_series(1,3) g;
  insert into deals select id, 'Client', display_name, '555000000'||right(id::text,1) from agents;
  insert into lead_bundles(id,name,format,criteria) values('${uid(99)}','Confirm these deals','client_leads', jsonb_build_object('kind','deal_no_policy','agent_id','${HAS_GRANT}'));
  insert into lead_bundle_grants(bundle_id,user_id) values('${uid(99)}','${HAS_GRANT}');
  update agents set paused=true where id in ('${HELD}','${HAS_GRANT}');`);

  await db.exec(oldFn);
  await assert.rejects(run(), /no longer eligible/, 'the old function must show the failure this fixes');
  assert.deepEqual(await returned(), []);

  await db.exec(await read('_perf_bot_skips_agents_on_lead_review.sql'));
  const first = await run();
  assert.equal(first.returned, 2);
  assert.equal(first.waiting_on_lead_access, 1);
  assert.deepEqual(await returned(), [OK, HAS_GRANT], 'everyone else is served, and an existing list still works');
  assert.equal((await rows(`select 1 from lead_bundles where criteria->>'agent_id'='${HELD}'`)).length, 0, 'no empty list left behind');

  await db.exec(`update agents set paused=false where id='${HELD}'`);
  assert.equal((await run()).returned, 1, 'handed over once the review ends');
  assert.deepEqual(await returned(), [HELD, OK, HAS_GRANT]);
  assert.equal((await run()).due, 0);
  console.log('perf bot lead review: ok');
} finally { await db.close(); }
