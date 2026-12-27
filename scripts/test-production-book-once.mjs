/** Isolated PostgreSQL check with synthetic rows; no network or production data.
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-production-book-once.mjs
 * Runs the old and new v_production_unified on the same rows for the server, an owner, an agent and a
 * stranger: rows must match, the new one must read the deal book once, and it must stay a security barrier.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VANTAGE = '00000000-0000-0000-0000-00000000a008', ORG = '00000000-0000-0000-0000-000000000001';
const APEX = id(1), OTHER = id(2), V1 = id(3), V2 = id(4), OWNER = id(10), AGENT = id(11), STRANGER = id(12);
let checks = 0;
const check = async (name, run) => { await run(); checks++; console.log(`PASS ${name}`); };

const rows = async uid => {
  await db.query(`select set_config('test.uid', $1, false)`, [uid ?? '']);
  if (uid) await db.exec('set role authenticated');
  const all = (await db.query('select x::text as r from public.v_production_unified x order by 1')).rows.map(x => x.r);
  const one = (await db.query('select x::text as r from public.v_production_unified x where agent_id = $1 order by 1', [APEX])).rows.map(x => x.r);
  const gaps = (await db.query(`select origin, count(*)::int n, sum(annual_premium)::int alp from public.v_production_unified group by 1 order by 1`)).rows;
  await db.exec('reset role');
  return { all, one, gaps };
};
const bookReads = async () => {
  const plan = (await db.query('explain select * from public.v_production_unified')).rows.map(r => r['QUERY PLAN']).join('\n');
  return (plan.match(/Scan on book_rows/g) ?? []).length;
};

try {
  await db.exec(`
    create role authenticated; create role anon;
    create table public.book_rows(row_key text, origin text, agent_id uuid, agent_name text, client_name text, carrier text, product text,
      policy_number text, annual_premium numeric, posted_date date, effective_date date, status text, synced_at timestamptz);
    create view public.v_production_canonical as select * from public.book_rows;
    create table public.production_external_daily_snapshots(id uuid default gen_random_uuid(), agency_name text, business_date date, reported_policies int,
      reported_alp numeric, source text, external_ref text, reported_at timestamptz, metadata jsonb, created_at timestamptz, updated_at timestamptz);
    create table public.vantage_producer_map(agentcloud_agent_id text, producer_name text, apex_agent_id uuid, matched_by text, created_at timestamptz, updated_at timestamptz);
    create function public.fn_agent_subagency(a uuid) returns text language sql stable as $$ select case when a in ('${V1}', '${V2}') then 'vantage' when a is not null then 'apex' end $$;
    create function public.api_is_full_reader() returns boolean language sql stable as $$ select current_setting('test.uid', true) = '${OWNER}' $$;
    create function public.api_scope_agent_ids() returns uuid[] language sql stable as $$ select case when current_setting('test.uid', true) = '${AGENT}' then array['${APEX}']::uuid[] else '{}'::uuid[] end $$;
    insert into public.book_rows(row_key, origin, agent_id, annual_premium, posted_date, status) values
      ('a1', 'native', '${APEX}', 1200, '2026-12-01', 'active'), ('a2', 'native', '${APEX}', 800, '2026-12-02', 'pending'),
      ('b1', 'carrier', '${OTHER}', 500, '2026-12-01', 'active'), ('n1', 'carrier', null, 300, '2026-12-01', 'active'),
      ('v1', 'native', '${V1}', 700, '2026-12-01', 'active'), ('v2', 'native', '${V2}', 900, '2026-12-03', 'active'),
      ('v3', 'native', '${V1}', 400, '2026-12-05', 'active'), ('u1', 'native', '${APEX}', null, null, 'active');
    insert into public.vantage_producer_map(agentcloud_agent_id, apex_agent_id) values ('p1', '${V1}'), ('p2', null);
    insert into public.production_external_daily_snapshots(agency_name, business_date, reported_policies, reported_alp, source, metadata, updated_at) values
      ('Vantage Financial', '2026-12-01', 3, 2700, 'manual', '{}', '2026-12-06Z'),
      ('APEX Financial', '2026-12-01', 5, 5000, 'manual', '{}', '2026-12-06Z'),
      ('APEX Financial', '2026-12-02', 1, 9000, 'manual', '{}', '2026-12-06Z'),
      ('APEX Financial', '2026-12-04', 2, 1000, 'manual', '{}', '2026-12-06Z'),
      ('Vantage Financial', '2026-12-03', 3, 3000, 'agentcloud_production_api', '{"organization_id":"${ORG}","verified":true,"producers":[{"agent_id":"p1","name":"P One","policies":2,"premium":1600},{"agent_id":"p2","name":"P Two","policies":1,"premium":1400}]}', '2026-12-06Z'),
      ('Vantage Financial', '2026-12-04', 2, 2200, 'agentcloud_production_api', '{"organization_id":"${ORG}","verified":true}', '2026-12-06Z'),
      ('Vantage Financial', '2026-12-05', 4, 4400, 'agentcloud_production_api', '{"organization_id":"${ORG}","verified":false}', '2026-12-06Z');
  `);
  await db.exec(await read('./fixtures/production-book-twice.sql'));
  await db.exec('grant select on all tables in schema public to authenticated');
  const who = { server: null, owner: OWNER, agent: AGENT, stranger: STRANGER };
  const before = {};
  for (const [name, uid] of Object.entries(who)) before[name] = await rows(uid);
  await check('the data covers book deals, outside gaps and outside producers', () => {
    assert.deepEqual(before.server.gaps.map(g => g.origin), ['agentcloud_producer', 'carrier', 'external_daily_gap', 'native']);
    assert.ok(before.agent.all.length > 0 && before.agent.all.length < before.owner.all.length);
    assert.equal(before.stranger.all.length, 0);
  });
  await check('the old view read the book twice', async () => assert.equal(await bookReads(), 2));

  await db.exec(await read('../supabase/migrations/20261223171500_production_book_once.sql'));
  for (const [name, uid] of Object.entries(who))
    await check(`${name}: same rows`, async () => assert.deepEqual(await rows(uid), before[name]));
  await check('the new view reads the book once', async () => assert.equal(await bookReads(), 1));
  await check('the view is still a security barrier and signed-in people can still read it', async () => {
    const v = (await db.query(`select reloptions::text o, has_table_privilege('authenticated', oid, 'select') ok, has_table_privilege('anon', oid, 'select') anon from pg_class where relname = 'v_production_unified'`)).rows[0];
    assert.deepEqual(v, { o: '{security_barrier=true}', ok: true, anon: false });
  });
  await check('the gap rule here still matches v_external_production_gap', async () => {
    const q = `select agency_name, business_date::text, gap_policies, gap_alp::text from public.v_external_production_gap where gap_policies > 0 order by 1, 2`;
    const manual = (await db.query(q)).rows.filter(g => !(g.agency_name === 'Vantage Financial' && ['2026-12-03', '2026-12-04'].includes(g.business_date)));
    const seen = (await db.query(`select split_part(row_key, ':', 2) a, split_part(row_key, ':', 3) d, count(*)::int n from public.v_production_unified where row_key like 'external-gap:%' group by 1, 2 order by 1, 2`)).rows;
    assert.deepEqual(seen, manual.map(g => ({ a: g.agency_name.toLowerCase().replace(' ', '-'), d: g.business_date, n: g.gap_policies })));
  });
  console.log(`${checks} checks passed`);
} finally { await db.close(); }
