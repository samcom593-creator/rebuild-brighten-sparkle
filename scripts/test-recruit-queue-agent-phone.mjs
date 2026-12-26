/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-recruit-queue-agent-phone.mjs
 * Migration 20261223140000: an applicant who is already an active agent under another email is matched by
 * first name + phone, or full name + recruiter. Planted breaks run in parallel; each must fail a check.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const SQL = await readFile(new URL('../supabase/migrations/20261223140000_recruit_queue_agent_phone_name.sql', import.meta.url), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const R1 = id(801), R2 = id(802);

const SCHEMA = `
  create role authenticated; create role anon; create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function public.api_is_staff() returns boolean language sql stable as $$ select coalesce(current_setting('test.staff', true) = '1', false) $$;
  create function public.calendar_is_scheduling_staff() returns boolean language sql stable as $$ select false $$;
  create table public.profiles(id uuid primary key, user_id uuid, email text, full_name text, phone text);
  create table public.agents(id uuid primary key, user_id uuid, profile_id uuid, status text, is_deactivated boolean,
    display_name text, recruiter_agent_id uuid);
  create table public.applications(id uuid primary key, first_name text, last_name text, email text, phone text, assigned_agent_id uuid);
`;
// [n, first, last, email, phone, recruiter, already an agent?]
const APPS = [
  [1, 'Ann', 'Lee', ' ANN@x.com ', null, null, true],              // email, as before
  [2, 'Bo ', 'Diaz', 'bo2@x.com', '+1 (608) 555-0102', R2, true],  // phone in another format
  [3, 'Cy', 'Diaz', 'cy@x.com', '6085550102', R2, false],          // family on Bo's phone
  [4, 'Dee', ' Fox', 'dee2@x.com', '6085550999', R1, true],        // name + recruiter, other phone
  [5, 'Dee', 'Fox', 'dee3@x.com', '6085550998', R2, false],        // same name, other recruiter
  [6, 'Eve', 'Orr', 'eve2@x.com', '6085550106', R1, false],        // terminated agent
  [7, 'Flo', 'Ray', 'flo2@x.com', '6085550107', R1, false],        // deactivated agent
  [8, 'Gil', 'Poe', 'gil@x.com', '555', null, false],              // short phone
  [9, 'Hal', null, 'hal2@x.com', null, R1, false],                 // first name only
  [10, 'Ida', 'Kim', '', '', null, false],                         // blanks never match blanks
  [11, 'Jo', 'May', 'jo2@x.com', '6085550111', null, true],        // profile linked by profile_id
];
// [n, status, deactivated, name, email, phone, recruiter, linked by profile_id?]
const AGENTS = [
  [1, 'active', null, 'Ann Lee', 'ann@x.com', null, R1], [2, 'active', false, 'Bo Diaz', 'bo@x.com', '608-555-0102', R1],
  [4, 'active', false, 'dee  fox', 'dee@x.com', '6085550104', R1], [6, 'terminated', false, 'Eve Orr', 'eve@x.com', '6085550106', R1],
  [7, 'active', true, 'Flo Ray', 'flo@x.com', '6085550107', R1], [8, 'active', false, 'Gil Moss', 'gm@x.com', '555', R1],
  [9, 'active', false, 'Hal', 'hal@x.com', null, R1], [10, 'active', false, 'Ida Moss', '', '', R1],
  [11, 'active', false, 'Jo May', 'jo@x.com', '6085550111', R2, true],
];
const WANT = APPS.filter(a => a[6]).map(a => a[0]);

const run = async sql => {
  const db = new PGlite(), failed = [];
  const check = async (name, fn) => { try { await fn(); } catch { failed.push(name); } };
  const ids = async () => (await db.query('select application_id a from public.fn_recruit_queue_agent_app_ids()')).rows
    .map(r => Number(r.a.slice(-12))).sort((a, b) => a - b);
  const set = (k, v) => db.query('select set_config($1, $2, false)', [k, v]);
  try {
    await db.exec(SCHEMA);
    for (const [n, f, l, e, p, r] of APPS)
      await db.query('insert into public.applications values ($1,$2,$3,$4,$5,$6)', [id(n), f, l, e, p, r]);
    for (const [n, st, de, nm, e, p, r, byProfile] of AGENTS) {
      await db.query('insert into public.profiles values ($1,$2,$3,$4,$5)', [id(200 + n), byProfile ? null : id(100 + n), e, nm, p]);
      await db.query('insert into public.agents values ($1,$2,$3,$4,$5,$6,$7)',
        [id(500 + n), byProfile ? null : id(100 + n), byProfile ? id(200 + n) : null, st, de, nm, r]);
    }
    await db.exec(sql); await db.exec(sql);
    await check('exactly the existing agents, each once', async () => assert.deepEqual(await ids(), WANT));
    await set('test.uid', id(1));
    await check('a signed-in agent gets nothing', async () => assert.deepEqual(await ids(), []));
    await set('test.staff', '1');
    await check('staff get the same list', async () => assert.deepEqual(await ids(), WANT));
    await check('anon cannot run it', async () => assert.equal((await db.query(
      "select has_function_privilege('anon', 'public.fn_recruit_queue_agent_app_ids()', 'execute') x")).rows[0].x, false));
  } finally { await db.close(); }
  return failed;
};

const swap = (from, to) => { assert.ok(SQL.includes(from), `planted break not found: ${from}`); return SQL.replace(from, to); };
const BREAKS = [
  ['phone alone is enough', swap("\n     and split_part(ag.nm, ' ', 1) = split_part(ap.nm, ' ', 1)", '')],
  ['short phones match', swap('length(ap.ph) = 10', 'length(ap.ph) > 0')],
  ['recruiter ignored', swap(' and ag.recruiter_agent_id = ap.assigned_agent_id', '')],
  ['single names match', swap("where position(' ' in ap.nm) > 0", '')],
  ['blank emails match', swap("where ag.email <> ''", '')],
  ['terminated agents dropped', swap("g.status = 'active'", 'true')],
  ['deactivated agents dropped', swap('and not coalesce(g.is_deactivated, false)', '')],
  ['profile_id link ignored', swap('pp.id = g.profile_id', 'false')],
  ['gate removed', swap('where (select ok from gate)', '')],
  ['anon left with EXECUTE', swap('revoke all on function public.fn_recruit_queue_agent_app_ids() from public, anon;', '')],
];
assert.deepEqual(await run(SQL), [], 'checks failed on the real migration');
for (let i = 0; i < BREAKS.length; i += 4)
  await Promise.all(BREAKS.slice(i, i + 4).map(async ([name, sql]) =>
    assert.ok((await run(sql)).length > 0, `planted break not caught: ${name}`)));
console.log(`OK recruit queue agent phone/name: ${WANT.length} of ${APPS.length} matched, ${BREAKS.length}/${BREAKS.length} planted breaks caught`);
