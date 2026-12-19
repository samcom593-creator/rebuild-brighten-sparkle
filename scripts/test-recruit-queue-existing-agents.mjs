/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-recruit-queue-existing-agents.mjs
 * Loads v_recruit_sla_queue as it ran on 2026-12-18, then migration 20261219020000 on top, and checks that
 * people who are already active agents (matched by email, not only by source_application_id) leave the
 * recruit call queue, that everyone else stays with the same row, and who may read what. Then it plants
 * small breaks in the migration; each one must fail a check.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const file = path => readFile(new URL(path, import.meta.url), 'utf8');
const BEFORE = await file('./fixtures/v-recruit-sla-queue-before-2026-12-19.sql');
const AFTER = await file('../supabase/migrations/20261219020000_recruit_queue_drop_existing_agents.sql');
let passed = 0;
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STAFF = id(900), SCHED = id(901), AGENT_USER = id(902);

const SCHEMA = `
  create role authenticated; create role anon; create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon, service_role;
  create type public.agent_status as enum ('active', 'inactive', 'terminated');
  create type public.license_status as enum ('licensed', 'pending', 'unlicensed');
  create table public.profiles(id uuid primary key, user_id uuid, email text);
  create table public.agents(id uuid primary key, user_id uuid, profile_id uuid, status public.agent_status,
    is_deactivated boolean, source_application_id uuid);
  create table public.applications(id uuid primary key, first_name text, state text, email text,
    license_status public.license_status, created_at timestamptz, human_first_contact_at timestamptz,
    human_last_contact_at timestamptz, recruiting_owner_user_id uuid, next_action text, next_action_due_at timestamptz,
    next_review_at timestamptz, last_contact_outcome text, last_contact_outcome_at timestamptz, owner_alerted_at timestamptz,
    last_automated_email_at timestamptz, is_duplicate boolean, record_type text, do_not_contact_at timestamptz,
    terminated_at timestamptz, closed_at timestamptz);
  create table public.interview_events(id serial primary key, application_id uuid, scheduled_at timestamptz,
    ended_at timestamptz, canceled_at timestamptz, outcome text, is_backfill_duplicate boolean default false, call_track text);
  create table public.next_step_messages(id serial primary key, application_id uuid, sent_at timestamptz);
  create function public.fn_wp3_cutoff() returns timestamptz language sql stable as $$ select timestamptz '2026-11-11 00:00Z' $$;
  create function public.fn_recruit_sam_user_id() returns uuid language sql stable as $$ select '${STAFF}'::uuid $$;
  create function public.fn_phx_business_minutes(a timestamptz, b timestamptz) returns integer language sql stable
    as $$ select (extract(epoch from (b - a)) / 60)::int $$;
  create function public.fn_staff_first_name(u uuid) returns text language sql stable as $$ select 'Sam'::text $$;
  create function public.api_is_staff() returns boolean language sql stable as $$ select current_setting('test.staff', true) = '1' $$;
  create function public.calendar_is_scheduling_staff() returns boolean language sql stable
    as $$ select current_setting('test.sched', true) = '1' $$;
  create function public.fn_application_has_agent(p uuid) returns boolean language sql stable security definer
    set search_path = public as $$ select exists (select 1 from public.agents g where g.source_application_id = p) $$;
  grant select on public.applications, public.interview_events, public.next_step_messages to authenticated, service_role;
  -- agents, profiles and auth.users are NOT granted: signed-in staff can only reach them through the definer function.
`;

// [n, label, email, license, call-no-outcome?]
const APPS = [
  [1, 'plain recruit', 'plain@x.com', 'unlicensed'],
  [2, 'agent linked by source_application_id', 'linked@x.com', 'licensed'],
  [3, 'agent profile by user_id', 'pu@x.com', 'licensed'],
  [4, 'agent profile by profile_id, upper-case', 'pid@x.com', 'pending'],
  [5, 'sign-in email only', 'au@x.com', 'unlicensed'],
  [6, 'case and spaces differ', '  Case@X.com ', 'unlicensed'],
  [7, 'terminated agent', 'term@x.com', 'licensed'],
  [8, 'active but deactivated agent', 'deact@x.com', 'unlicensed'],
  [9, 'inactive agent', 'inact@x.com', 'unlicensed'],
  [10, 'blank email, agent with blank email', '', 'unlicensed'],
  [11, 'no email, agent with no email', null, 'unlicensed'],
  [12, 'call with no outcome, is an agent', 'cno@x.com', 'licensed', true],
  [13, 'call with no outcome, not an agent', 'cnop@x.com', 'licensed', true],
  [14, 'licensed recruit, not an agent', 'lp@x.com', 'licensed'],
  [15, 'agent with is_deactivated null', 'dn@x.com', 'unlicensed'],
  [16, 'second application of agent 3', 'PU@x.com', 'unlicensed'],
];
// [n, user_id, profile_id, status, is_deactivated, source_application_id] + profile/auth emails below
const AGENTS = [
  [2, id(102), null, 'active', false, id(2)],
  [3, id(103), null, 'active', false, null],
  [4, null, id(204), 'active', false, null],
  [5, id(105), null, 'active', false, null],
  [6, id(106), null, 'active', false, null],
  [7, id(107), null, 'terminated', true, null],
  [8, id(108), null, 'active', true, null],
  [9, id(109), null, 'inactive', false, null],
  [10, id(110), null, 'active', false, null],
  [11, id(111), null, 'active', false, null],
  [12, id(112), null, 'active', false, null],
  [15, id(115), null, 'active', null, null],
];
const PROFILES = [ // [id, user_id, email]
  [id(203), id(103), 'pu@x.com'], [id(204), null, 'PID@x.com'], [id(206), id(106), 'case@x.com '],
  [id(207), id(107), 'term@x.com'], [id(208), id(108), 'deact@x.com'], [id(209), id(109), 'inact@x.com'],
  [id(210), id(110), ''], [id(211), id(111), null], [id(212), id(112), 'cno@x.com'], [id(215), id(115), 'dn@x.com'],
];
const AUTH_USERS = [[id(105), 'au@x.com'], [id(110), '   '], [id(111), null]];

const OLD_SET = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const NEW_SET = [1, 7, 8, 9, 10, 11, 13, 14];

const seed = async db => {
  await db.exec(SCHEMA);
  for (const [n, label, email, lic, cno] of APPS) {
    await db.query(`insert into public.applications(id, first_name, state, email, license_status, created_at, record_type)
      values ($1, $2, 'TX', $3, $4, now() - interval '2 days', 'application')`, [id(n), label, email, lic]);
    if (cno) await db.query(`insert into public.interview_events(application_id, scheduled_at, call_track)
      values ($1, now() - interval '1 day', 'licensed')`, [id(n)]);
  }
  for (const [n, user, profile, status, deact, src] of AGENTS)
    await db.query('insert into public.agents values ($1, $2, $3, $4, $5, $6)', [id(500 + n), user, profile, status, deact, src]);
  for (const p of PROFILES) await db.query('insert into public.profiles values ($1, $2, $3)', p);
  for (const u of AUTH_USERS) await db.query('insert into auth.users values ($1, $2)', u);
};

const as = async (db, role, settings, run) => {
  for (const k of ['test.uid', 'test.staff', 'test.sched']) await db.query('select set_config($1, $2, false)', [k, settings[k] ?? '']);
  if (role) await db.exec(`set role ${role}`);
  try { return await run(); } finally { await db.exec('reset role'); }
};
const ns = rows => rows.map(r => Number(r.application_id.slice(-12))).sort((a, b) => a - b);
const queue = async db => (await db.query(`select (to_jsonb(q) - 'age_business_minutes') as row, q.application_id
  from public.v_recruit_sla_queue q order by q.application_id`)).rows;
const cols = async db => (await db.query(`select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) c
  from information_schema.columns where table_schema = 'public' and table_name = 'v_recruit_sla_queue'`)).rows[0].c;

// Runs every check against one migration text; returns the names of the checks that failed.
const suite = async (migration, { log = false } = {}) => {
  const db = new PGlite();
  const failed = [];
  const check = async (name, run) => {
    try { await run(); if (log) { passed++; console.log(`PASS ${name}`); } } catch (e) { failed.push(name); if (log) console.log(`FAIL ${name}: ${e.message}`); }
  };
  await seed(db);
  await db.exec(BEFORE);
  const before = await queue(db);
  const beforeCols = await cols(db);
  await check('before: the old queue lists the agents matched only by email', async () => assert.deepEqual(ns(before), OLD_SET));
  try { await db.exec(migration); } catch (e) { failed.push(`migration applies: ${e.message}`); await db.close(); return failed; }
  const after = await queue(db);

  await check('after: agents matched by email leave the queue, everyone else stays', async () => assert.deepEqual(ns(after), NEW_SET));
  await check('kept rows are unchanged, column for column', async () => {
    const old = new Map(before.map(r => [r.application_id, r.row]));
    for (const r of after) assert.deepEqual(r.row, old.get(r.application_id), r.row.first_name);
  });
  await check('call-no-outcome rows follow the same rule', async () => {
    assert.deepEqual(after.filter(r => r.row.sla_state === 'CALL_NO_OUTCOME').map(r => r.row.first_name), ['call with no outcome, not an agent']);
  });
  await check('view keeps its columns and their order', async () => assert.equal(await cols(db), beforeCols));
  await check('function gives each application once and never a null', async () => {
    const r = (await db.query(`select count(*)::int n, count(distinct application_id)::int d, count(application_id)::int nn
      from public.fn_recruit_queue_agent_app_ids()`)).rows[0];
    assert.equal(r.n, 7); assert.equal(r.d, r.n); assert.equal(r.nn, r.n);
  });
  await check('signed-in staff see the same queue without reading agents directly', async () => {
    const rows = await as(db, 'authenticated', { 'test.uid': STAFF, 'test.staff': '1' }, () => queue(db));
    assert.deepEqual(ns(rows), NEW_SET);
    await as(db, 'authenticated', { 'test.uid': STAFF, 'test.staff': '1' }, () =>
      assert.rejects(db.query('select 1 from public.agents limit 1'), /permission denied/));
  });
  await check('scheduling staff see the same queue', async () => {
    const rows = await as(db, 'authenticated', { 'test.uid': SCHED, 'test.sched': '1' }, () => queue(db));
    assert.deepEqual(ns(rows), NEW_SET);
  });
  await check('a signed-in agent gets no queue rows and no ids from the function', async () => {
    await as(db, 'authenticated', { 'test.uid': AGENT_USER }, async () => {
      assert.equal((await queue(db)).length, 0);
      assert.equal((await db.query('select count(*)::int n from public.fn_recruit_queue_agent_app_ids()')).rows[0].n, 0);
    });
  });
  await check('anon cannot run the function or read the view', async () => {
    const r = (await db.query(`select has_function_privilege('anon', 'public.fn_recruit_queue_agent_app_ids()', 'execute') f,
      has_table_privilege('anon', 'public.v_recruit_sla_queue', 'select') v`)).rows[0];
    assert.equal(r.f, false); assert.equal(r.v, false);
    await as(db, 'anon', {}, () => assert.rejects(db.query('select * from public.fn_recruit_queue_agent_app_ids()'), /permission denied/));
  });
  await check('service role reads the full new queue', async () => {
    const rows = await as(db, 'service_role', {}, () => queue(db));
    assert.deepEqual(ns(rows), NEW_SET);
  });
  await check('migration can run twice', async () => { await db.exec(migration); assert.deepEqual(ns(await queue(db)), NEW_SET); });
  await db.close();
  return failed;
};

const failed = await suite(AFTER, { log: true });
assert.deepEqual(failed, [], `checks failed: ${failed.join('; ')}`);

const swap = (from, to) => {
  assert.ok(AFTER.includes(from), `planted break not found: ${from}`);
  return AFTER.replace(from, to);
};
const BREAKS = [
  ['applicant email compared without trim/lower', swap('on e.email = lower(btrim(a.email))', 'on e.email = a.email')],
  ['inactive and terminated agents dropped too', swap("where g.status = 'active'\n       and ", 'where ')],
  ['deactivated agents dropped too', swap('and not coalesce(g.is_deactivated, false)\n', '\n')],
  ['null is_deactivated read as deactivated', swap('not coalesce(g.is_deactivated, false)', 'not g.is_deactivated')],
  ['sign-in email ignored', swap('(values (p.email), (pp.email), (u.email))', '(values (p.email), (pp.email))')],
  ['profile_id profile ignored', swap('(values (p.email), (pp.email), (u.email))', '(values (p.email), (u.email))')],
  ['blank agent emails match blank applicant emails', swap("and btrim(v.email) <> ''", '')],
  ['gate open to every signed-in user', swap('auth.uid() is null or public.api_is_staff()', 'true or public.api_is_staff()')],
  ['anon left with EXECUTE', swap('revoke all on function public.fn_recruit_queue_agent_app_ids() from public, anon;', '')],
  ['view does not use the function', swap('     and not exists (select 1 from public.fn_recruit_queue_agent_app_ids() x where x.application_id = a.id)\n', '')],
];
let caught = 0;
for (const [name, text] of BREAKS) {
  const f = await suite(text);
  assert.ok(f.length > 0, `planted break not caught: ${name}`);
  caught++;
  console.log(`CAUGHT ${name} -> ${f[0]}`);
}
console.log(`OK recruit queue existing agents: ${passed} checks, ${caught}/${BREAKS.length} planted breaks caught`);
