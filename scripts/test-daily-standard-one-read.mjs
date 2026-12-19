/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-daily-standard-one-read.mjs
 * Runs the old and new fn_my_daily_standard on the same rows: answers must match, and the new one
 * must read the production view once instead of once per streak day.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const check = async (name, run) => { await run(); checks++; console.log(`PASS ${name}`); };

// Each case: the signed-in user, the daily goal, and deals as [agent, days before today, premium].
const AGENT = id(1), CANON = id(2), PROFILE_AGENT = id(3), USER = id(10), PROFILE_USER = id(11), NOBODY = id(12);
const run = (n, deals, gap = []) => Array.from({ length: n }, (_, i) => i).filter(i => !gap.includes(i)).flatMap(i => deals.map(([a, p]) => [a, i, p]));
const cases = [
  { name: 'no agent row', user: NOBODY, goal: '1', deals: [] },
  { name: 'agent with no deals', user: USER, goal: '1', deals: [] },
  { name: 'agent found through profile', user: PROFILE_USER, goal: '1', deals: [[PROFILE_AGENT, 0, 500], [PROFILE_AGENT, 1, 300]] },
  { name: 'goal hit today, 5-day streak split across agent and canonical rows', user: USER, goal: '1',
    deals: [...run(5, [[AGENT, 400]]).filter(([, d]) => d % 2 === 0), ...run(5, [[CANON, 250]]).filter(([, d]) => d % 2 === 1), [AGENT, 6, 100]] },
  { name: 'today short of goal, streak counts from yesterday', user: USER, goal: '2',
    deals: [[AGENT, 0, 900], ...run(4, [[AGENT, 100], [CANON, 200]]).filter(([, d]) => d > 0)] },
  { name: 'streak capped at 90 days', user: USER, goal: '2', deals: run(120, [[AGENT, 100], [AGENT, 50]]) },
  { name: 'cap from yesterday reaches back 90 days', user: USER, goal: '1', deals: run(92, [[AGENT, 10]]).filter(([, d]) => d > 0) },
  { name: 'future-dated and old deals, null premium', user: USER, goal: '1',
    deals: [[AGENT, -3, 700], [AGENT, -1, null], [AGENT, 0, null], [AGENT, 0, 1200.5], [AGENT, 95, 50], [AGENT, 200, 50], [CANON, 6, 80], [CANON, 7, 80]] },
  { name: 'deals with no posting date', user: USER, goal: '1', deals: [[AGENT, null, 300], [AGENT, 0, 100]] },
  { name: 'goal of zero', user: USER, goal: '0', deals: [[AGENT, 3, 100]] },
  { name: 'missing goal setting falls back to 1', user: USER, goal: null, deals: run(3, [[AGENT, 100]], [1]) },
];

try {
  await db.exec(`
    create role authenticated; create role anon;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table public.system_settings(key text primary key, value text);
    create table public.profiles(id uuid primary key, user_id uuid);
    create table public.agents(id uuid primary key, user_id uuid, profile_id uuid references public.profiles(id));
    create table public.v_agent_canonical_map(agent_id uuid primary key, canonical_agent_id uuid);
    create table public.production_rows(agent_id uuid, posted_date date, annual_premium numeric);
    -- The view counts every time it is read, the way each read of the real view costs ~130ms.
    create function public.read_production() returns setof public.production_rows language plpgsql as $$
    begin
      perform set_config('test.reads', (coalesce(nullif(current_setting('test.reads', true), ''), '0')::int + 1)::text, false);
      return query select * from public.production_rows;
    end $$;
    create view public.v_production_canonical as select * from public.read_production();
    insert into public.profiles values ('${id(20)}', '${PROFILE_USER}');
    insert into public.agents values ('${AGENT}', '${USER}', null), ('${CANON}', null, null), ('${PROFILE_AGENT}', null, '${id(20)}');
    insert into public.v_agent_canonical_map values ('${AGENT}', '${CANON}'), ('${CANON}', '${CANON}');
  `);

  const evaluate = async () => {
    const out = [];
    for (const c of cases) {
      await db.exec('truncate public.production_rows; delete from public.system_settings;');
      if (c.goal !== null) await db.query("insert into public.system_settings values ('producer_deal_goal_daily', $1)", [c.goal]);
      for (const [agent, back, premium] of c.deals) {
        await db.query(`insert into public.production_rows values ($1, case when $2::int is null then null else (now() at time zone 'America/Phoenix')::date - $2::int end, $3)`, [agent, back, premium]);
      }
      await db.query("select set_config('test.uid', $1, false), set_config('test.reads', '0', false)", [c.user]);
      const { rows: [r] } = await db.query('select public.fn_my_daily_standard() as s');
      const { rows: [n] } = await db.query("select current_setting('test.reads')::int as reads");
      out.push({ name: c.name, result: r.s, reads: n.reads });
    }
    return out;
  };

  const original = await read('20261130040000_daily_standard.sql');
  const start = original.indexOf('create or replace function public.fn_my_daily_standard()');
  const end = original.indexOf('$$;', start) + 3;
  assert(start >= 0 && end > start, 'Load the function as it runs in production today.');
  await db.exec(original.slice(start, end));
  const before = await evaluate();

  const migration = await read('20261217223000_daily_standard_one_read.sql');
  assert(!/\b(?:delete\s+from|truncate|update\s+public\.|insert\s+into|drop\s+)/i.test(migration), 'The migration only replaces the function.');
  await db.exec(migration);
  await db.exec(migration);
  const after = await evaluate();

  await check('negative control: the old function reads the view once per streak day', async () => {
    const capped = before.find(x => x.name === 'streak capped at 90 days');
    assert.equal(capped.result.streak, 90);
    assert.equal(capped.reads, 91, 'week read + one read per streak day');
  });
  for (let i = 0; i < cases.length; i++) {
    await check(`same answer: ${cases[i].name}`, async () => assert.deepEqual(after[i].result, before[i].result));
  }
  await check('the new function reads the view at most once', async () => {
    for (const x of after) assert.ok(x.reads <= 1, `${x.name}: ${x.reads} reads`);
    assert.equal(after.filter(x => x.result.has_agent).every(x => x.reads === 1), true);
  });
  await check('signed-out callers and anon still cannot run it', async () => {
    const { rows } = await db.query("select has_function_privilege('anon', 'public.fn_my_daily_standard()', 'execute') as anon, has_function_privilege('authenticated', 'public.fn_my_daily_standard()', 'execute') as authed");
    assert.deepEqual(rows[0], { anon: false, authed: true });
  });
  const streaks = before.map(x => x.result.streak).filter(s => s !== undefined);
  assert.ok(new Set(streaks).size >= 4, `cases cover several streak lengths: ${streaks}`);
  console.log(`${checks} checks passed`);
} finally {
  await db.close();
}
