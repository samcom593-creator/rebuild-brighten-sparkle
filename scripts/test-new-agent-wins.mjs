// Disposable PostgreSQL regression: applicant emails may only show active policies, counted from the join date.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-new-agent-wins.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = await readdir(dir);
const read = suffix => readFile(new URL(files.find(f => f.endsWith(suffix)), dir), 'utf8');
const old = await read('_applicant_ask_and_unlicensed_push.sql');
const start = old.indexOf('create or replace function public.fn_new_agent_wins');
const oldFn = old.slice(start, old.indexOf('revoke all on function public.fn_new_agent_wins', start));
const db = new PGlite();
const wins = async () => (await db.query('select public.fn_new_agent_wins(5) w')).rows[0].w;
try {
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table agents(id int primary key, display_name text, created_at timestamptz, licensed_at timestamptz, license_status text default 'licensed',
    status text default 'active', is_deactivated boolean, is_inactive boolean);
  create table deals(id uuid primary key default gen_random_uuid(), agent_id int, policy_status_standard text, ap numeric, posted date, origin text default 'apex_native', book_status text default 'submitted');
  create function fn_agent_is_roster_excluded(int) returns boolean language sql stable as $$ select false $$;
  insert into agents(id, display_name, created_at, licensed_at) values
    (1,'Unpaid Uma', now()-interval '80 days', now()-interval '80 days'),
    (2,'Active Abe', now()-interval '30 days', now()-interval '3 days'),
    (3,'Veteran Vic', now()-interval '200 days', now()-interval '5 days');
  insert into deals(agent_id, policy_status_standard, ap, posted) values
    (1,'Issued, Not Paid',20000,current_date-2),(1,'Pending',1500,current_date-2),
    (2,'Active',2000,current_date-10),(2,'Pending',900,current_date-2),(2,'Active',5000,current_date-300),
    (3,'Active',9000,current_date-2);
  insert into deals(agent_id, ap, posted, origin, book_status) values
    (2,700,current_date-1,'carrier_book','active'),(1,800,current_date-1,'carrier_book','submitted'),(1,600,current_date-1,'agentlink','active');
  create view mat_production_unified as select case origin when 'apex_native' then id::text else 'external:'||id end row_key, origin, agent_id, book_status status, ap annual_premium, posted posted_date from deals;`);
  await db.exec(oldFn);
  assert.equal((await wins())[0].first_name, 'Unpaid', 'the old function must show the problem this fixes');
  await db.exec(await read('_new_agent_wins_active_policies.sql'));
  assert.deepEqual(await wins(), [{ first_name: 'Active', days: 30, alp: 2700 }]);
  const line = (await db.query('select public.fn_unlicensed_wins_lines(3) l')).rows[0].l;
  assert.match(line, /\*Active\* joined 30 days ago and has \*\$2,700\* a year in active policies/);
  console.log('new agent wins: ok');
} finally { await db.close(); }
