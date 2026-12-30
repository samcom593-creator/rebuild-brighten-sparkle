// Disposable PostgreSQL regression: Sam's one-tap "Take back all untouched leads".
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-take-back-all.mjs
//
// 2026-12-18: six people held 1,931 leads they had never touched. lead_pull_back_all runs the same
// per-agent take-back (lead_pull_back) for every holder in one call. This test loads the real
// lead_pull_back, lead_hold_set and unworked-item functions from their migration, then checks:
// only untouched leads come back, worked ones stay, Sam's own leads stay, a pack two agents share is
// still taken when one of them worked it (second pass), only Sam with a live session can run it,
// anon cannot call it, and one summary row records each agent's before and after counts.
// Three mutants (one pass, Sam's leads included, Aisha allowed) must each fail the same checks.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const files = await readdir(new URL('supabase/migrations/', root));
const named = (suffix) => readFile(new URL(`supabase/migrations/${files.find(f => f.endsWith(suffix))}`, root), 'utf8');
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SAM = '71826bba-5577-4810-a226-1f6f2ad5288a';
const SESSION = uid(777);
const [AISHA, A, B, C, D, E] = [2, 11, 12, 13, 14, 15].map(uid);

// lift single function statements out of the migration that defines them in production
const base = await named('_lead_manager_readymode_all.sql');
const fn = (name) => {
  const m = base.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`, 'i'));
  assert.ok(m, `${name} not found in its migration`);
  return m[0];
};
const realFns = ['lead_hold_set', 'fn_lead_unworked_items', 'fn_lead_unworked_items_from', 'lead_pull_back'].map(fn).join('\n');
const migration = await named('_lead_take_back_all.sql');

async function fresh(sql) {
  const db = new PGlite();
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.sessions(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('test.jwt', true), ''), '{}')::jsonb $$;
  -- production bodies
  create function public.is_sam() returns boolean language sql stable security definer set search_path to 'public', 'auth' as $$
    select coalesce(auth.uid() = '${SAM}'::uuid, false)
       and exists (select 1 from auth.sessions s where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid) $$;
  create table public.call_access_grants(user_id uuid primary key);
  create function public.can_view_sold_calls() returns boolean language sql stable as
    $$ select exists(select 1 from public.call_access_grants g where g.user_id = auth.uid()) $$;
  insert into public.call_access_grants values ('${SAM}'), ('${AISHA}');
  insert into auth.sessions values ('${SESSION}');
  create table public.agents(id uuid primary key default gen_random_uuid(), user_id uuid, display_name text, canonical_agent_id uuid, created_at timestamptz default now());
  insert into public.agents(user_id, display_name) values ('${AISHA}','Aisha'),('${A}','Stockpiler'),('${B}','Bea'),('${C}','Cal'),('${D}','Dee'),('${E}','Eli'),('${SAM}','Sam');
  create table public.lead_bundles(id uuid primary key default gen_random_uuid(), archived_at timestamptz);
  create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_at timestamptz default now(), revoked_at timestamptz, revoked_by uuid);
  create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, phone10 text,
    status text default 'new', status_at timestamptz, status_by uuid, removed_at timestamptz);
  create table public.lead_bundle_events(id bigserial primary key, bundle_id uuid references public.lead_bundles(id), item_id uuid, user_id uuid, actor uuid, action text not null, detail jsonb, at timestamptz not null default now());
  create table public.lead_agent_holds(id uuid primary key default gen_random_uuid(), user_id uuid, held_at timestamptz default now(), held_by uuid, reason text, lifted_at timestamptz, lifted_by uuid);
  create unique index lead_agent_holds_one_open on public.lead_agent_holds(user_id) where lifted_at is null;
  create function pg_temp.pack(p_users uuid[], p_worked_by uuid, p_worked int, p_new int) returns uuid language plpgsql as $$
  declare b uuid; begin
    insert into public.lead_bundles default values returning id into b;
    insert into public.lead_bundle_grants(bundle_id, user_id) select b, u from unnest(p_users) u;
    insert into public.lead_bundle_items(bundle_id, phone10, status, status_at, status_by)
      select b, md5(b::text||g), 'no_answer', now() - interval '1 day', p_worked_by from generate_series(1, p_worked) g;
    insert into public.lead_bundle_items(bundle_id, phone10) select b, md5(b::text||'n'||g) from generate_series(1, p_new) g;
    return b; end $$;
  -- A: 300 untouched + 10 worked; B: 50 untouched; C: 5 worked only; Aisha: 20 untouched; Sam: 7 untouched;
  -- D and E share one pack: D worked 1, E worked none, 4 untouched
  select pg_temp.pack(array['${A}']::uuid[], '${A}', 10, 300), pg_temp.pack(array['${B}']::uuid[], null, 0, 50),
         pg_temp.pack(array['${C}']::uuid[], '${C}', 5, 0), pg_temp.pack(array['${AISHA}']::uuid[], null, 0, 20),
         pg_temp.pack(array['${SAM}']::uuid[], null, 0, 7), pg_temp.pack(array['${D}','${E}']::uuid[], '${D}', 1, 4);
  `);
  await db.exec(realFns);
  await db.exec(sql);
  return db;
}
const as = async (db, who, session = true) => {
  await db.exec(`select set_config('test.uid', '${who ?? ''}', false), set_config('test.jwt', '${session ? JSON.stringify({ session_id: SESSION }) : '{}'}', false)`);
};
const one = async (db, q) => (await db.query(q)).rows[0];
const untouched = async (db, u) => (await one(db, `select count(i.id)::int n from public.lead_bundle_grants g
  join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
  join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null and i.status = 'new'
  where g.revoked_at is null and g.user_id = '${u}'`)).n;
const refused = async (db, q) => { try { await db.query(q); return null; } catch (e) { return e.code ?? e.message; } };

async function scenario(sql) {
  const db = await fresh(sql);
  try {
    // nobody but Sam with a live session
    await as(db, AISHA);
    assert.equal(await refused(db, `select public.lead_pull_back_all()`), '42501', 'Aisha cannot reset the whole floor');
    await as(db, SAM, false);
    assert.equal(await refused(db, `select public.lead_pull_back_all()`), '42501', 'Sam without a live session is refused');
    await as(db, null);
    assert.equal(await refused(db, `select public.lead_pull_back_all()`), '42501', 'no user is refused');
    assert.equal((await one(db, `select has_function_privilege('anon', 'public.lead_pull_back_all(boolean)', 'execute') ok`)).ok, false, 'anon cannot call it');
    assert.equal((await one(db, `select has_function_privilege('authenticated', 'public.lead_pull_back_all(boolean)', 'execute') ok`)).ok, true);
    assert.equal(await untouched(db, A), 300, 'refused calls changed nothing');

    await as(db, SAM);
    const r = (await one(db, `select public.lead_pull_back_all() r`)).r;
    assert.equal(r.taken, 374, '300 + 50 + 20 + the 4 in the shared pack');
    assert.equal(r.paused, false);
    const by = Object.fromEntries(r.agents.map(a => [a.user_id, a]));
    assert.deepEqual(Object.keys(by).sort(), [AISHA, A, B, D, E].sort(), 'everyone holding untouched leads except Sam; Cal held none');
    assert.equal(by[A].untouched_before, 300); assert.equal(by[A].taken, 300); assert.equal(by[A].name, 'Stockpiler');
    assert.equal(by[B].taken, 50); assert.equal(by[AISHA].taken, 20);
    assert.equal(by[D].taken, 4, 'the shared pack is taken from the agent who worked it once the other is revoked');
    assert.equal(by[E].taken, 0); assert.equal(by[E].shared_packs_revoked, 1);
    for (const u of [AISHA, A, B, D, E]) assert.equal(await untouched(db, u), 0, `${u} holds no untouched leads`);
    assert.equal(await untouched(db, SAM), 7, "Sam's own leads stay");
    const kept = await one(db, `select count(*) filter (where status <> 'new')::int worked, count(*) filter (where status = 'new')::int fresh
      from public.lead_bundle_items where removed_at is null`);
    assert.equal(kept.worked, 16, 'worked leads stay with the agent (10 + 5 + 1)');
    assert.equal(kept.fresh, 7, "only Sam's untouched leads are still out");
    assert.equal((await one(db, `select count(*)::int n from public.lead_agent_holds where lifted_at is null`)).n, 0, 'nobody paused unless asked');
    const ev = await db.query(`select detail from public.lead_bundle_events where action = 'pulled_back_all'`);
    assert.equal(ev.rows.length, 1, 'one summary row per run');
    assert.equal(ev.rows[0].detail.taken, 374);
    assert.equal(ev.rows[0].detail.agents.find(a => a.user_id === A).untouched_before, 300);
    assert.equal((await one(db, `select count(*)::int n from public.lead_bundle_events where action = 'pulled_back'`)).n, 4, 'per-pack rows as with a single take-back');

    // a second tap finds nothing and writes nothing
    const again = (await one(db, `select public.lead_pull_back_all() r`)).r;
    assert.equal(again.taken, 0); assert.deepEqual(again.agents, []);
    assert.equal((await one(db, `select count(*)::int n from public.lead_bundle_events where action = 'pulled_back_all'`)).n, 1);

    // with pause: everyone who held untouched leads is paused, Sam is not
    await db.exec(`select pg_temp.pack(array['${B}']::uuid[], null, 0, 3)`);
    const p = (await one(db, `select public.lead_pull_back_all(true) r`)).r;
    assert.equal(p.taken, 3); assert.equal(p.paused, true);
    const held = (await db.query(`select user_id from public.lead_agent_holds where lifted_at is null`)).rows.map(x => x.user_id);
    assert.deepEqual(held, [B]);
  } finally {
    await db.close();
  }
}

await scenario(migration);
console.log('lead_pull_back_all: 1 scenario, all checks pass');

const mutants = {
  'one pass only': migration.replace('for v_pass in 1..2 loop', 'for v_pass in 1..1 loop'),
  "takes Sam's own leads": migration.replaceAll('g.user_id is distinct from v_me', 'true'),
  'Aisha allowed': migration.replace('if not public.is_sam() then', 'if not public.can_view_sold_calls() then'),
};
let caught = 0;
for (const [label, sql] of Object.entries(mutants)) {
  assert.notEqual(sql, migration, `mutant "${label}" did not change the migration`);
  try { await scenario(sql); console.error(`mutant NOT caught: ${label}`); }
  catch (e) { if (!(e instanceof assert.AssertionError)) throw e; caught += 1; }
}
assert.equal(caught, Object.keys(mutants).length, 'every mutant must fail the scenario');
console.log(`mutants caught: ${caught} of ${Object.keys(mutants).length}`);
