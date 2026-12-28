/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-roster-exclusion-one-lookup.mjs
 * Runs the old and new v_agentlink_book_scoped on the same book: rows must match, as the owner and as a
 * signed-in user who cannot read mv_agent_truth, and the roster check must run per agent, not per row.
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

// Agents, by how the roster check should treat them.
const A = {
  mvExcluded: id(1),        // mv_agent_truth says excluded
  mvKept: id(2),            // mv says kept, even though roster_exclusions lists it (mv wins)
  liveExcluded: id(3),      // not in mv; listed in roster_exclusions
  liveCanonExcluded: id(4), // not in mv; its canonical agent is listed
  liveKept: id(5),          // not in mv; not listed
  mvNullLive: id(6),        // mv row with roster_excluded null; listed, so excluded
  hidden: id(7),            // signed-in user cannot see this agent's rows
  canon: id(40),
};
const day = n => `2026-11-${String(n).padStart(2, '0')}`;
// [deal_key, agent_name, agent_id, client, premium, effective, posted]
const fullBook = [
  ['d01', 'Ann', A.mvExcluded, 'Cara', 1200, day(1), day(2)],
  ['d02', 'Ben', A.mvKept, 'Dan', 900, day(1), day(2)],
  ['d03', 'Ben', A.mvKept, 'dan ', 900, day(1), day(5)],   // same deal re-posted: newest wins
  ['d04', 'Cal', A.liveExcluded, 'Eve', 600, day(3), day(3)],
  ['d05', 'Dee', A.liveCanonExcluded, 'Fay', 700, day(3), day(4)],
  ['d06', 'Eli', A.liveKept, 'Gus', 800, day(4), day(4)],
  ['d07', 'Eli', A.liveKept, 'Hal', 800, day(4), day(4)],
  ['d08', 'Fox', A.mvNullLive, 'Ivy', 500, day(6), day(6)],
  ['d09', 'Unmatched', null, 'Jo', 300, day(7), day(7)],    // no agent: always kept
  ['d10', 'Unmatched', null, 'Jo', 300, day(7), day(8)],    // and still de-duplicated
  ['d11', 'Hid', A.hidden, 'Kim', 400, day(9), day(9)],
  ['d12', 'Eli', A.liveKept, null, null, null, null],
];
const books = [
  { name: 'mixed book', rows: fullBook },
  { name: 'empty book', rows: [] },
  { name: 'every agent excluded', rows: fullBook.filter(r => [A.mvExcluded, A.liveExcluded, A.liveCanonExcluded].includes(r[2])) },
  { name: 'only deals with no agent', rows: fullBook.filter(r => r[2] === null) },
];

const setup = async db => {
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create table public.agentlink_book(deal_key text primary key, agent_name text, agent_id uuid, client_name text, carrier text,
      product text, policy_number text, status text, is_dead boolean, monthly_premium numeric, annual_premium numeric,
      effective_date date, posted_date date, source text, imported_at timestamptz, user_id integer, carrier_id integer,
      pipeline_client_id integer, face_amount numeric, client_first_name text, client_last_name text, policy_expiration_date date);
    alter table public.agentlink_book enable row level security;
    create policy book_read on public.agentlink_book for select to authenticated using (agent_id is distinct from '${A.hidden}');
    grant select on public.agentlink_book to authenticated, service_role;
    create table public.mv_agent_truth(agent_id uuid primary key, roster_excluded boolean);
    create table public.roster_exclusions(agent_id uuid primary key);
    create table public.v_agent_canonical_map(agent_id uuid primary key, canonical_agent_id uuid);
    -- Same logic as production; it also counts its calls so the test can see per-row vs per-agent.
    create function public.fn_agent_is_roster_excluded_live(p_agent_id uuid) returns boolean
    language plpgsql stable security definer set search_path = public as $f$
    begin
      perform set_config('test.live_calls', (coalesce(nullif(current_setting('test.live_calls', true), ''), '0')::int + 1)::text, false);
      return exists (select 1 from public.roster_exclusions x
        where x.agent_id = coalesce((select m.canonical_agent_id from public.v_agent_canonical_map m where m.agent_id = p_agent_id), p_agent_id));
    end $f$;
    insert into public.mv_agent_truth values ('${A.mvExcluded}', true), ('${A.mvKept}', false), ('${A.mvNullLive}', null), ('${A.hidden}', false);
    insert into public.roster_exclusions values ('${A.mvKept}'), ('${A.liveExcluded}'), ('${A.canon}'), ('${A.mvNullLive}');
    insert into public.v_agent_canonical_map values ('${A.liveCanonExcluded}', '${A.canon}');
  `);
  const truth = await read('20260904210000_production_truth_materialized.sql');
  const fs = truth.indexOf('create or replace function public.fn_agent_is_roster_excluded(p_agent_id uuid)');
  const fe = truth.indexOf('$f$;', fs) + 4;
  assert(fs >= 0 && fe > fs, 'Load fn_agent_is_roster_excluded as it runs in production today.');
  await db.exec(truth.slice(fs, fe));
  await db.exec('grant execute on function public.fn_agent_is_roster_excluded(uuid) to anon, authenticated, service_role;');
  const dedupe = await read('20260824030000_book_dedupe.sql');
  const vs = dedupe.indexOf('create or replace view public.v_agentlink_book_scoped');
  const ve = dedupe.indexOf('b.deal_key;', vs) + 'b.deal_key;'.length;
  assert(vs >= 0 && ve > vs, 'Load v_agentlink_book_scoped as it runs in production today.');
  await db.exec(dedupe.slice(vs, ve));
  await db.exec('grant select on public.v_agentlink_book_scoped to authenticated, service_role;');
};

const evaluate = async db => {
  const out = [];
  for (const b of books) {
    await db.exec('delete from public.agentlink_book');
    for (const [k, name, agent, client, prem, eff, posted] of b.rows) {
      await db.query('insert into public.agentlink_book(deal_key, agent_name, agent_id, client_name, annual_premium, effective_date, posted_date) values ($1,$2,$3,$4,$5,$6,$7)',
        [k, name, agent, client, prem, eff, posted]);
    }
    const res = { name: b.name };
    for (const role of ['postgres', 'authenticated']) {
      await db.exec(`reset role; select set_config('test.live_calls', '0', false); set role ${role};`);
      const { rows } = await db.query('select * from public.v_agentlink_book_scoped');
      await db.exec('reset role');
      const { rows: [c] } = await db.query("select current_setting('test.live_calls')::int as n");
      res[role] = rows; res[`${role}_live_calls`] = c.n;
    }
    out.push(res);
  }
  return out;
};
const keys = rows => rows.map(r => r.deal_key).sort();

const db = new PGlite();
try {
  await setup(db);
  const before = await evaluate(db);
  const colsBefore = (await db.query("select attname, format_type(atttypid, atttypmod) t from pg_attribute where attrelid = 'public.v_agentlink_book_scoped'::regclass and attnum > 0 order by attnum")).rows;

  await check('negative control: the old view hides the right deals', async () => {
    const m = before[0];
    assert.deepEqual(keys(m.postgres), ['d03', 'd06', 'd07', 'd10', 'd11', 'd12']);
    assert.deepEqual(keys(m.authenticated), ['d03', 'd06', 'd07', 'd10', 'd12']);
    assert.ok(m.postgres_live_calls >= 6, `old view checks the roster once per row: ${m.postgres_live_calls}`);
  });

  const migration = await read('20261218003000_roster_exclusion_one_lookup.sql');
  assert(!/\b(?:delete\s+from|truncate|update\s+public\.|insert\s+into|drop\s+)/i.test(migration), 'The migration only replaces a view and adds a function.');
  await db.exec(migration);
  await db.exec(migration);
  const after = await evaluate(db);

  for (let i = 0; i < books.length; i++) {
    for (const role of ['postgres', 'authenticated']) {
      await check(`same rows: ${books[i].name}, read as ${role}`, async () => assert.deepEqual(after[i][role], before[i][role]));
    }
  }
  await check('the roster check runs once per agent, not once per book row', async () => {
    const m = after[0];
    // 7 distinct agents in the mixed book; only those missing from mv_agent_truth (or null there) reach the live check
    assert.ok(m.postgres_live_calls <= 4, `live checks: ${m.postgres_live_calls}`);
    assert.ok(m.postgres_live_calls < before[0].postgres_live_calls);
  });
  await check('same columns, same order and types', async () => {
    const cols = (await db.query("select attname, format_type(atttypid, atttypmod) t from pg_attribute where attrelid = 'public.v_agentlink_book_scoped'::regclass and attnum > 0 order by attnum")).rows;
    assert.deepEqual(cols, colsBefore);
    const { rows: [o] } = await db.query("select reloptions from pg_class where oid = 'public.v_agentlink_book_scoped'::regclass");
    assert.deepEqual(o.reloptions, ['security_invoker=true']);
  });
  await check('anon cannot run the new lookup; signed-in users and the service can', async () => {
    const { rows: [r] } = await db.query(`select has_function_privilege('anon', 'public.fn_roster_excluded_among(uuid[])', 'execute') as anon,
      has_function_privilege('authenticated', 'public.fn_roster_excluded_among(uuid[])', 'execute') as authed,
      has_function_privilege('service_role', 'public.fn_roster_excluded_among(uuid[])', 'execute') as svc,
      has_table_privilege('authenticated', 'public.mv_agent_truth', 'select') as authed_reads_mv`);
    assert.deepEqual(r, { anon: false, authed: true, svc: true, authed_reads_mv: false });
  });
  await check('the lookup answers only for the ids it is given', async () => {
    await db.exec('set role authenticated');
    const ask = async ids => (await db.query('select x from public.fn_roster_excluded_among($1::uuid[]) x', [ids])).rows.map(r => r.x).sort();
    assert.deepEqual(await ask([A.liveKept, A.mvKept]), []);
    assert.deepEqual(await ask([]), []);
    assert.deepEqual(await ask([null, A.liveExcluded, A.liveExcluded]), [A.liveExcluded]);
    assert.deepEqual(await ask(Object.values(A)), [A.mvExcluded, A.liveExcluded, A.liveCanonExcluded, A.mvNullLive, A.canon].sort());
    await db.exec('reset role');
  });

  const mutants = [
    ['deals with no agent dropped', m => m.replace('where b.agent_id is null\n   or b.agent_id not in', 'where b.agent_id not in')],
    ['no live fallback for agents missing from mv_agent_truth', m => m.replace('coalesce(t.roster_excluded, public.fn_agent_is_roster_excluded_live(u.id))', 'coalesce(t.roster_excluded, false)')],
    ['mv_agent_truth ignored', m => m.replace('coalesce(t.roster_excluded, public.fn_agent_is_roster_excluded_live(u.id))', 'public.fn_agent_is_roster_excluded_live(u.id)')],
  ];
  for (const [name, mutate] of mutants) {
    await check(`mutant caught: ${name}`, async () => {
      const bad = mutate(migration);
      assert.notEqual(bad, migration, 'mutation applied');
      await db.exec(bad);
      const out = await evaluate(db);
      assert.notDeepEqual(out.map(o => keys(o.postgres)), before.map(o => keys(o.postgres)));
      await db.exec(migration);
    });
  }
  console.log(`${checks} checks passed`);
} finally {
  await db.close();
}
