/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-owner-daily-standard-one-read.mjs
 * Runs the owner fn_daily_standard as it ran in production on 2026-12-18 and the one-read version on the
 * same rows: answers must match, the new one must read the production view once instead of four times,
 * and small breaks in the new one must change an answer.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const file = path => readFile(new URL(path, import.meta.url), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const check = async (name, run) => { await run(); checks++; console.log(`PASS ${name}`); };

// Agents: [n, status, license, inactive, deactivated, display_name, profile full_name, canonical n]
const AGENTS = [
  [1, 'active', 'licensed', false, false, 'Ava', null, null],
  [2, 'active', 'licensed', false, false, null, 'Ben Profile', null],
  [3, 'active', 'licensed', false, false, null, null, null],          // no name at all -> 'Agent'
  [4, 'active', 'licensed', false, false, 'Cara', null, 5],           // deals booked under canonical 5
  [5, 'inactive', 'licensed', false, false, 'Cara (old row)', null, 5],
  [6, 'active', 'licensed', true, false, 'Dee inactive flag', null, null],
  [7, 'active', 'licensed', false, true, 'Eli deactivated', null, null],
  [8, 'active', 'unlicensed', false, false, 'Fay unlicensed', null, null],
  [9, 'active', 'licensed', false, false, 'Gus silent', null, null],
  [10, 'active', 'licensed', false, false, 'Hal', null, null],
];
// Deals: [agent n, days before today | 'ms' (month start) | 'ms-1', premium, origin]
const cases = [
  { name: 'no deals at all', deals: [] },
  { name: 'today, month, 7-day and 30-day edges', deals: [
    [1, 0, 1200, null], [1, 6, 300, null], [1, 7, 400, null], [1, 29, 500, null], [1, 30, 600, null], [1, 31, 700, null],
    [2, 0, 900, null], [10, 'ms', 250, null], [10, 'ms-1', 260, null], [9, 30, 610, null]] },
  { name: 'external daily gap counts premium but not deals', deals: [
    [1, 0, 5000, 'external_daily_gap'], [1, 0, 800, null], [2, 3, 2000, 'external_daily_gap'], [3, 'ms', 100, 'external_daily_gap']] },
  { name: 'canonical rows count for the live agent', deals: [[5, 0, 700, null], [5, 10, 300, null], [4, 2, 150, null]] },
  { name: 'inactive, deactivated and unlicensed agents stay off the list', deals: [
    [6, 0, 999, null], [7, 1, 888, null], [8, 2, 777, null], [9, 45, 400, null]] },
  { name: 'average deal window 120 days, zero and null premium skipped', deals: [
    [1, 60, 3000, null], [1, 119, 2000, null], [1, 120, 99999, null], [1, 200, 50000, null], [2, 5, 0, null], [2, 6, null, null]] },
  { name: 'future-dated and undated deals', deals: [[1, -2, 450, null], [3, -40, 650, null], [2, null, 999, null], [10, 0, 100, null]] },
  { name: 'everyone sold, no one silent', deals: [[1, 1, 100, null], [2, 2, 100, null], [3, 3, 100, null], [5, 4, 100, null], [9, 5, 100, null], [10, 6, 100, null]] },
];

const SCHEMA = `
  create role authenticated; create role anon;
  create schema auth; create schema galaxy_operations;
  create function public.is_sam() returns boolean language sql stable as $$ select current_setting('test.owner', true) = 'sam' $$;
  create function public.apex_is_admin() returns boolean language sql stable as $$ select current_setting('test.owner', true) = 'admin' $$;
  create function galaxy_operations.agency_daily_production_goal(d date) returns table(base_ap numeric, hire_bonus_ap numeric)
    language sql stable as $$ select 14000::numeric, 1500::numeric $$;
  create table public.system_settings(key text primary key, value text);
  create table public.profiles(id uuid primary key, user_id uuid, full_name text);
  create table public.agents(id uuid primary key, status text, license_status text, is_inactive boolean, is_deactivated boolean,
    origin text, created_at timestamptz default now(), display_name text, profile_id uuid references public.profiles(id), user_id uuid);
  create table public.v_agent_canonical_map(agent_id uuid primary key, canonical_agent_id uuid);
  create table public.applications(id serial primary key, created_at timestamptz default now());
  create table public.interview_events(id serial primary key, scheduled_at timestamptz, canceled_at timestamptz, is_backfill_duplicate boolean);
  create table public.production_rows(row_key text, agent_id uuid, posted_date date, annual_premium numeric, origin text);
  -- Each read of the real view costs ~230ms; this one counts how often it is read.
  create function public.read_production() returns setof public.production_rows language plpgsql as $$
  begin
    perform set_config('test.reads', (coalesce(nullif(current_setting('test.reads', true), ''), '0')::int + 1)::text, false);
    return query select * from public.production_rows;
  end $$;
  create view public.v_production_canonical as select * from public.read_production();
  insert into public.system_settings values ('production_goal_daily', '14000'), ('hire_goal_daily', '2'),
    ('producer_deal_goal_daily', '1'), ('goal_standard_label', 'The Standard');
  insert into public.applications(created_at) values (now() - interval '3 days'), (now() - interval '40 days');
  insert into public.interview_events(scheduled_at, canceled_at, is_backfill_duplicate) values
    (now() - interval '2 days', null, false), (now() + interval '1 day', null, false), (now() - interval '1 day', now(), false);
`;

const evaluate = async (owner = 'sam') => {
  const out = [];
  for (const c of cases) {
    await db.exec('truncate public.production_rows;');
    let k = 0;
    for (const [agent, back, premium, origin] of c.deals) {
      const fromMonthStart = back === 'ms' || back === 'ms-1';
      const day = fromMonthStart ? "date_trunc('month', now() at time zone 'America/Phoenix')::date + $2::int"
        : "case when $2::int is null then null else (now() at time zone 'America/Phoenix')::date - $2::int end";
      await db.query(`insert into public.production_rows values ($1, $3, ${day}, $4, $5)`,
        [`r${k++}`, fromMonthStart ? (back === 'ms' ? 0 : -1) : back, id(agent), premium, origin]);
    }
    await db.query("select set_config('test.owner', $1, false), set_config('test.reads', '0', false)", [owner]);
    const { rows: [r] } = await db.query('select public.fn_daily_standard() as s');
    const { rows: [n] } = await db.query("select current_setting('test.reads')::int as reads");
    out.push({ name: c.name, result: r.s, reads: n.reads });
  }
  return out;
};

try {
  await db.exec(SCHEMA);
  for (const [n, status, lic, inactive, deact, name, full, canon] of AGENTS) {
    const profile = full ? id(100 + n) : null;
    if (profile) await db.query('insert into public.profiles(id, full_name) values ($1, $2)', [profile, full]);
    await db.query('insert into public.agents(id, status, license_status, is_inactive, is_deactivated, display_name, profile_id) values ($1,$2,$3,$4,$5,$6,$7)',
      [id(n), status, lic, inactive, deact, name, profile]);
    if (canon) await db.query('insert into public.v_agent_canonical_map values ($1, $2)', [id(n), id(canon)]);
  }

  await db.exec(await file('fixtures/fn-daily-standard-before-2026-12-18.sql'));
  const before = await evaluate();
  const beforeForbidden = await evaluate('nobody');

  const migration = await file('../supabase/migrations/20261218203000_owner_daily_standard_one_read.sql');
  assert(!/\b(?:delete\s+from|truncate|update\s+public\.|insert\s+into|drop\s+|grant\s+|revoke\s+)/i.test(migration), 'The migration only replaces the function.');
  await db.exec(migration);
  await db.exec(migration);
  const after = await evaluate();
  const afterForbidden = await evaluate('nobody');

  await check('negative control: the old function reads the view four times', async () => {
    for (const x of before) assert.equal(x.reads, 4, x.name);
  });
  for (let i = 0; i < cases.length; i++) {
    await check(`same answer: ${cases[i].name}`, async () => assert.deepEqual(after[i].result, before[i].result));
  }
  await check('the new function reads the view once', async () => {
    for (const x of after) assert.equal(x.reads, 1, x.name);
  });
  await check('non-owners still get forbidden without reading anything', async () => {
    for (const x of [...beforeForbidden, ...afterForbidden]) assert.deepEqual([x.result, x.reads], [{ error: 'forbidden' }, 0]);
  });

  // The cases must exercise what the rewrite touches, or "same answer" proves nothing.
  const edges = before[1].result, gap = before[2].result, canon = before[3].result, avg = before[5].result;
  await check('cases reach the windows, the gap rule, canonical rows and the average', async () => {
    assert.ok(edges.producers.some(p => p.deals_7d > 0) && edges.what_it_takes.silent_licensed_30d > 0);
    assert.ok(gap.today_actual.ap > 5000 && gap.today_actual.deals === 1);
    assert.ok(canon.producers.some(p => p.name === 'Cara'));
    assert.ok(avg.what_it_takes.avg_deal !== 1640 && !avg.producers.some(p => p.name.startsWith('Dee')));
    assert.ok(before.some(x => x.result.producers.some(p => p.name === 'Agent')) && before.some(x => x.result.producers.some(p => p.name === 'Ben Profile')));
  });

  const mutants = [
    ['silent window includes day 30', 'p.posted_date > v_today - 30', 'p.posted_date >= v_today - 30'],
    ['7-day deals count the external gap', "v.posted_date > v_today - 7 and v.origin is distinct from 'external_daily_gap'", 'v.posted_date > v_today - 7'],
    ['one read only covers 30 days', 'v.posted_date > v_today - 120', 'v.posted_date > v_today - 30'],
    ['canonical rows dropped from the producer list', 'on v.agent_id in (l.id, l.canonical_id)', 'on v.agent_id = l.id'],
    ['zero premium kept in the average', 'where x.annual_premium > 0', 'where x.annual_premium >= 0'],
  ];
  for (const [label, from, to] of mutants) {
    await check(`mutant caught: ${label}`, async () => {
      assert.equal(migration.split(from).length, 2, `mutant anchor appears once: ${from}`);
      await db.exec(migration.replace(from, to));
      const got = await evaluate();
      assert.ok(got.some((x, i) => JSON.stringify(x.result) !== JSON.stringify(before[i].result)), 'some answer changes');
    });
  }
  console.log(`${checks} checks passed`);
} finally {
  await db.close();
}
