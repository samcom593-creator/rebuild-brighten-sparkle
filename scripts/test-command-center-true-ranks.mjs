/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-command-center-true-ranks.mjs
 * v_agent_command_center ranked agents from production the signed-in agent could read (only their own),
 * so every agent ranked #1. After the fix each agent reads exactly the owner's row for themselves, and
 * nobody, through the view or the function, reads another agent's numbers.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const read = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const check = async (name, run) => { await run(); checks++; console.log(`PASS ${name}`); };

const U = { owner: id(100), mgr: id(101), x: id(102), y: id(103), z: id(104), w: id(105), stranger: id(199) };
const A = { owner: id(1), mgr: id(2), x: id(3), xTwin: id(4), y: id(5), z: id(6), w: id(7), gone: id(8) };
// [agent, user, manager, canonical, deactivated, premium posted today]
const agents = [
  [A.owner, U.owner, null, null, false, 0],
  [A.mgr, U.mgr, null, null, false, 5000],
  [A.x, null, A.mgr, null, false, 3000],
  [A.xTwin, U.x, A.mgr, A.x, false, 500],   // X logs in through a merged-away twin; its deal counts for X
  [A.y, U.y, A.mgr, null, false, 8000],
  [A.z, U.z, null, null, false, 1000],
  [A.w, U.w, A.mgr, null, false, 0],
  [A.gone, null, A.mgr, null, true, 9000],  // deactivated: still in the ranking, as before
];
const agentUsers = { mgr: A.mgr, x: A.x, y: A.y, z: A.z, w: A.w };

const setup = async db => {
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $f$
      select nullif(nullif(current_setting('request.jwt.claims', true), '')::json->>'sub', '')::uuid $f$;
    create type public.application_status as enum ('new', 'approved', 'rejected');
    create type public.onboarding_stage as enum ('pre_licensed', 'licensed');
    create type public.agent_status as enum ('active', 'inactive');
    create table public.agents(id uuid primary key, user_id uuid, agent_code text, display_name text, profile_id uuid,
      status public.agent_status default 'active', onboarding_stage public.onboarding_stage default 'licensed', license_status text default 'licensed',
      manager_id uuid, is_presenting boolean default false, is_deactivated boolean default false, canonical_agent_id uuid);
    create table public.profiles(id uuid primary key, full_name text, email text);
    create table public.user_roles(user_id uuid, role text);
    create table public.v_agent_canonical_map(agent_id uuid primary key, canonical_agent_id uuid);
    create table public.deals(agent_id uuid, commission_cents integer, chargeback_status text, status text);
    create table public.daily_production(agent_id uuid, production_date date, presentations integer, hours_called numeric(10,2), deals_closed integer);
    create table public.v_applications_real(assigned_agent_id uuid, status public.application_status, terminated_at timestamptz, created_at timestamptz, last_contacted_at timestamptz);
    create table public.production_rows(agent_id uuid, posted_date date, annual_premium numeric);
    create function public.is_owner() returns boolean language sql stable security definer set search_path = public as $f$
      select exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = 'admin') $f$;
    create function public.production_can_read_agent(p_agent_id uuid) returns boolean language sql stable security definer set search_path = public as $f$
      select public.is_owner() or p_agent_id in (select coalesce(me.canonical_agent_id, me.id) from public.agents me where me.user_id = auth.uid())
        or p_agent_id in (select me.id from public.agents me where me.user_id = auth.uid()) $f$;
    -- Like production: signed-in callers only see production for agents they may read.
    create view public.v_production_canonical with (security_invoker = true) as
      select agent_id, posted_date, annual_premium from public.production_rows
      where current_user <> all ('{anon,authenticated}'::name[]) or public.production_can_read_agent(agent_id);
    grant usage on schema auth to anon, authenticated, service_role;
    -- Signed-in users can read these tables (prod scopes them with RLS); the view reads them as its owner.
    grant select on public.production_rows, public.agents, public.profiles, public.user_roles, public.v_agent_canonical_map,
      public.deals, public.daily_production, public.v_applications_real, public.v_production_canonical to authenticated, service_role;
    insert into public.user_roles values ('${U.owner}', 'admin');
  `);
  for (const [a, u, m, canon, gone, ap] of agents) {
    await db.query('insert into public.agents(id, user_id, agent_code, display_name, manager_id, canonical_agent_id, is_deactivated) values ($1,$2,$3,$4,$5,$6,$7)',
      [a, u, `C${a.slice(-2)}`, `Agent ${a.slice(-2)}`, m, canon, gone]);
    if (canon) await db.query('insert into public.v_agent_canonical_map values ($1, $2)', [a, canon]);
    if (ap > 0) {
      await db.query("insert into public.production_rows values ($1, (now() at time zone 'America/Phoenix')::date, $2)", [a, ap]);
      await db.query("insert into public.deals values ($1, $2, null, 'active')", [a, ap * 10]);
      await db.query("insert into public.daily_production values ($1, (now() at time zone 'America/Phoenix')::date, 2, 1.5, 1)", [a]);
    }
  }
  await db.query("insert into public.deals values ($1, 0, 'charged_back', 'lapsed')", [A.y]);
  await db.query("insert into public.v_applications_real values ($1, 'new', null, now(), null)", [A.mgr]);
  const old = await read('20261017030000_agent_portal_self_read_canonical.sql');
  const vs = old.indexOf('CREATE OR REPLACE VIEW public.v_agent_command_center AS');
  const ve = old.indexOf('WHERE me.user_id = auth.uid());', vs) + 'WHERE me.user_id = auth.uid());'.length;
  assert(vs >= 0 && ve > vs, 'Load v_agent_command_center as it runs in production today.');
  await db.exec(old.slice(vs, ve));
  await db.exec('grant select on public.v_agent_command_center to authenticated, service_role;');
};

const as = async (db, role, user, sql) => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)", [user ? JSON.stringify({ sub: user, role }) : '']);
  await db.exec(`set role ${role}`);
  try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); }
};
const byId = rows => Object.fromEntries(rows.map(r => [r.agent_id, r]));
const hasFn = async db => (await db.query("select to_regprocedure('public.fn_command_center_production()') is not null as ok")).rows[0].ok;

const evaluate = async db => {
  const owner = await as(db, 'authenticated', U.owner, 'select * from public.v_agent_command_center order by agent_id');
  const self = {};
  const direct = {};
  for (const [who, agentId] of Object.entries(agentUsers)) {
    self[who] = await as(db, 'authenticated', U[who], 'select * from public.v_agent_command_center order by agent_id');
    if (await hasFn(db)) direct[who] = (await as(db, 'authenticated', U[who], 'select agent_id from public.fn_command_center_production()')).map(r => r.agent_id);
    assert.ok(agentId);
  }
  const stranger = await as(db, 'authenticated', U.stranger, 'select * from public.v_agent_command_center');
  return { owner, self, direct, stranger };
};

const db = new PGlite();
try {
  await setup(db);
  const before = await evaluate(db);
  const truthBefore = byId(before.owner);
  const colsSql = "select attname, format_type(atttypid, atttypmod) t from pg_attribute where attrelid = 'public.v_agent_command_center'::regclass and attnum > 0 order by attnum";
  const colsBefore = (await db.query(colsSql)).rows;

  await check('negative control: the old view tells agents ranked #3 and #4 they are #1', async () => {
    assert.equal(truthBefore[A.y].rank_agency_mtd, 2);
    assert.equal(truthBefore[A.mgr].rank_agency_mtd, 3);
    assert.equal(truthBefore[A.x].rank_agency_mtd, 4);
    assert.equal(truthBefore[A.x].rank_team_mtd, 3);
    assert.equal(before.self.x[0].rank_agency_mtd, 1);
    assert.equal(before.self.x[0].rank_team_mtd, 1);
    assert.equal(before.self.mgr[0].rank_agency_mtd, 1);
    assert.equal(Number(before.self.x[0].ap_mtd), 3500, 'own premium was right; only the rank was wrong');
  });

  const migration = await read('20261218020000_command_center_true_ranks.sql');
  assert(!/\b(?:delete\s+from|truncate|update\s+public\.|insert\s+into|drop\s+)/i.test(migration), 'The migration only replaces a view and adds a function.');
  await db.exec(migration);
  await db.exec(migration);
  const after = await evaluate(db);
  const truth = byId(after.owner);

  const noState = rows => rows.map(({ activity_state, ...r }) => r);
  await check('the owner reads the same rows as before (activity aside)', async () => assert.deepEqual(noState(after.owner), noState(before.owner)));
  await check('activity counts the Phoenix day: dialed today reads active_today at any hour', async () => {
    const st = byId(after.owner);
    for (const a of [A.mgr, A.x, A.y, A.z]) assert.equal(st[a].activity_state, 'active_today', a);
    for (const a of [A.owner, A.w]) assert.equal(st[a].activity_state, 'never_dialed', a);
  });
  for (const [who, agentId] of Object.entries(agentUsers)) {
    await check(`${who} reads exactly the owner's row for themselves`, async () => {
      assert.equal(after.self[who].length, 1);
      assert.deepEqual(after.self[who][0], truth[agentId]);
    });
    await check(`${who} calling the function directly gets only their own row`, async () => assert.deepEqual(after.direct[who], [agentId]));
  }
  await check('X, signed in through a merged-away twin, sees #4 in the agency and #3 on the team', async () => {
    assert.equal(after.self.x[0].agent_id, A.x);
    assert.equal(after.self.x[0].rank_agency_mtd, 4);
    assert.equal(after.self.x[0].rank_team_mtd, 3);
    assert.equal(Number(after.self.x[0].ap_mtd), 3500);
  });
  await check('a signed-in user with no agent row reads nothing', async () => {
    assert.deepEqual(after.stranger, []);
    assert.deepEqual(await as(db, 'authenticated', U.stranger, 'select * from public.fn_command_center_production()'), []);
  });
  await check('anon cannot run the function; signed-in users and the service can', async () => {
    const { rows: [r] } = await db.query(`select has_function_privilege('anon', 'public.fn_command_center_production()', 'execute') as anon,
      has_function_privilege('authenticated', 'public.fn_command_center_production()', 'execute') as authed,
      has_function_privilege('service_role', 'public.fn_command_center_production()', 'execute') as svc`);
    assert.deepEqual(r, { anon: false, authed: true, svc: true });
  });
  await check('same columns, same order and types; the view is still not security_invoker', async () => {
    assert.deepEqual((await db.query(colsSql)).rows, colsBefore);
    const { rows: [o] } = await db.query("select reloptions from pg_class where oid = 'public.v_agent_command_center'::regclass");
    assert.equal(o.reloptions, null);
  });

  const summary = out => JSON.stringify({ o: out.owner, s: out.self, d: out.direct, x: out.stranger });
  const good = summary(after);
  const mutants = [
    ['function answers for every agent', m => m.replace('where public.is_owner()\n     or coalesce(dp.agent_id, tr.agent_id) in (', 'where true or coalesce(dp.agent_id, tr.agent_id) in (')],
    ['function runs as the caller (ranks from own deals again)', m => m.replace('stable\nsecurity definer', 'stable\nsecurity invoker')],
    ['team rank across the whole agency', m => m.replace('partition by a_1.manager_id ', '')],
    ['activity back on the UTC day', m => m.replace("prod.last_production_date = (now() at time zone 'America/Phoenix')::date then", 'prod.last_production_date = current_date + 1 then')],
    ['own row matched without the canonical id', m => m.replace('select coalesce(me.canonical_agent_id, me.id)\n', 'select me.id\n')],
  ];
  for (const [name, mutate] of mutants) {
    await check(`mutant caught: ${name}`, async () => {
      const bad = mutate(migration);
      assert.notEqual(bad, migration, 'mutation applied');
      await db.exec(bad);
      assert.notEqual(summary(await evaluate(db)), good);
      await db.exec(migration);
    });
  }
  console.log(`${checks} checks passed`);
} finally {
  await db.close();
}
