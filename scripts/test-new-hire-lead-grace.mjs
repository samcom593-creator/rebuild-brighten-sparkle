// Disposable PostgreSQL regression: a new hire's first 14 days are never held off free leads.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-new-hire-lead-grace.mjs
//
// 2026-12-19 live: 14 hires from the last 14 days carried production holds. The "no deal on 2 weekdays" rule
// took the 12-10 cohort's leads on their second day, and the autopilot gate ("no production the prior day")
// held the same hires again the morning their leads were put back, on day 9, before any of them had a carrier
// contract. Both rules now read galaxy_operations.lead_new_hire_grace(), one answer for "first 14 days".
// Checks run the real functions from the migration against a pinned clock:
//   gate  Sat 2026-12-19 07:10 Phoenix: the day-9 hire is not held and their open hold is lifted, the hire
//         contracted on 12-15 is not held, a veteran with no deal is held, a roster import created the same day
//         as the hire gets no grace, a hold the owner set by hand stays.
//   sweep Thu 2026-12-17 23:45 Central: the day-7 hire who holds leads and has no deal keeps them, a veteran
//         holder with no deal comes off.
//   one-time lift in the migration: only autopilot holds of people in grace, never a hand-set pause.
// Mutants: a grace function that returns nobody (the old rule) and a sweep without the grace clause must fail.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const files = await readdir(new URL('supabase/migrations/', root));
const migration = await readFile(new URL(`supabase/migrations/${files.find(f => f.endsWith('_new_hire_lead_grace.sql'))}`, root), 'utf8');
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SAM = '71826bba-5577-4810-a226-1f6f2ad5288a';
const [NEW, LATE, VET, IMP, PAUSED, SOLD, WEEK1, VETH] = [1, 2, 3, 4, 5, 6, 7, 8].map(uid);
const AUTO = 'autopilot: no production the prior day';

const pick = (re, label) => { const m = migration.match(re); assert.ok(m, `${label} not found in migration`); return m[0].replaceAll('now()', 'public.test_now()'); };
const grace = pick(/create or replace function galaxy_operations\.lead_new_hire_grace\([\s\S]*?\n\$\$;/i, 'lead_new_hire_grace');
const gate = pick(/create or replace function galaxy_operations\.fn_autopilot_production_gate\([\s\S]*?\$function\$;/i, 'gate');
const sweep = pick(/create or replace function galaxy_operations\.no_sale_sweep\([\s\S]*?\$function\$;/i, 'sweep');
const lift = pick(/update public\.lead_agent_holds h set lifted_at = now\(\)\n where h\.lifted_at is null\n   and h\.reason = 'autopilot[\s\S]*?;\n/i, 'one-time lift');
const graceClause = /\n\s*-- 2026-12-19: a new hire's first 14 days are never counted against them\n[^\n]*\n/;
assert.match(sweep, graceClause, 'sweep grace clause not found');
const noGraceSweep = sweep.replace(graceClause, '\n');
const noGrace = `create or replace function galaxy_operations.lead_new_hire_grace(p_day date) returns table(user_id uuid, grace_ends date)
  language sql stable as $$ select null::uuid, null::date where false $$;`;

async function fresh(now, graceSql = grace, sweepSql = sweep) {
  const db = new PGlite();
  await db.exec(`
  create schema galaxy_operations;
  create function public.test_now() returns timestamptz language sql stable as $$ select timestamptz '${now}' $$;
  create table public.system_settings(key text primary key, value text);
  create table public.agents(id uuid primary key default gen_random_uuid(), user_id uuid, display_name text, created_at timestamptz,
    status text default 'active', origin text, canonical_agent_id uuid, contracted_at timestamptz);
  insert into public.agents(user_id, display_name, created_at, origin, contracted_at) values
    ('${NEW}', 'New Hire', '2026-12-10 15:00+00', 'hire_link', null),
    ('${LATE}', 'Late Contract', '2026-11-01 15:00+00', 'hire_link', '2026-12-15 15:00+00'),
    ('${VET}', 'Veteran', '2026-06-01 15:00+00', 'hire_link', '2026-06-05 15:00+00'),
    ('${IMP}', 'Imported', '2026-12-10 15:00+00', 'import', '2026-12-10 16:00+00'),
    ('${PAUSED}', 'Paused By Owner', '2026-12-10 15:00+00', 'hire_link', null),
    ('${SOLD}', 'Sold Yesterday', '2026-06-01 15:00+00', 'hire_link', '2026-06-05 15:00+00'),
    ('${WEEK1}', 'Week One', '2026-12-10 15:00+00', 'application', null),
    ('${VETH}', 'Veteran Holder', '2026-05-01 15:00+00', 'hire_link', '2026-05-05 15:00+00'),
    ('${SAM}', 'Sam', '2025-01-01 15:00+00', 'direct_add', '2025-01-01 15:00+00');
  create table galaxy_operations.verified_agent_hire_dates(agent_id uuid, hired_at timestamptz, hire_day date);
  insert into galaxy_operations.verified_agent_hire_dates select id, created_at - interval '1 day', (created_at at time zone 'America/Phoenix')::date - 1
    from public.agents where user_id = '${NEW}';
  create table public.deals(id bigserial primary key, agent_id uuid, posted_at timestamptz, duplicate_of_deal_id bigint, status text);
  create table public.deal_comp_splits(deal_id bigint, partner_agent_id uuid);
  insert into public.deals(agent_id, posted_at, status) select id, '2026-12-18 20:00+00', 'submitted' from public.agents where user_id = '${SOLD}';
  create table public.lead_agent_holds(id bigserial primary key, user_id uuid, held_at timestamptz default now(), held_by uuid,
    reason text, lifted_at timestamptz, departure_confirmed boolean default false);
  create unique index lead_agent_holds_one_open on public.lead_agent_holds(user_id) where lifted_at is null;
  insert into public.lead_agent_holds(user_id, reason) values ('${NEW}', '${AUTO}'), ('${PAUSED}', '${AUTO}');
  create function galaxy_operations.lead_view_paused(p uuid) returns boolean language sql stable as $$ select p = '${PAUSED}'::uuid $$;
  -- the no-sale sweep's neighbours (stubs shaped like production)
  create table public.v_production_canonical(agent_id uuid, posted_date date, origin text);
  create table public.v_agent_canonical_map(agent_id uuid, canonical_agent_id uuid);
  create table public.lead_bundle_grants(id bigserial primary key, user_id uuid, revoked_at timestamptz);
  insert into public.lead_bundle_grants(user_id) values ('${WEEK1}'), ('${VETH}'), ('${SAM}');
  create table galaxy_operations.lead_removal_runs(id bigserial primary key, user_id uuid, reason text, restored_at timestamptz);
  create table galaxy_operations.no_sale_removals(id bigint generated always as identity primary key, user_id uuid not null,
    week_start date not null, missed_days date[] not null, run_id bigint not null, removed_at timestamptz default now(),
    restored_at timestamptz, restore_note text, unique (user_id, week_start));
  create function galaxy_operations.fresh_lead_allocation_paused(p uuid) returns boolean language sql stable as $$ select false $$;
  create function galaxy_operations.lead_recipient_available(p uuid) returns boolean language sql stable as $$ select true $$;
  create function galaxy_operations.lead_removal_restore(p_run bigint) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function galaxy_operations.lead_remove_all_as(p_user uuid, p_reason text, p_note uuid, p_kind text) returns jsonb language plpgsql as $$
  declare v bigint; begin
    update public.lead_bundle_grants set revoked_at = now() where user_id = p_user and revoked_at is null;
    insert into galaxy_operations.lead_removal_runs(user_id, reason) values (p_user, p_reason) returning id into v;
    return jsonb_build_object('removal_run', v); end $$;
  `);
  await db.exec(graceSql);
  await db.exec(gate);
  await db.exec(sweepSql);
  return db;
}
const rows = async (db, sql) => (await db.query(sql)).rows;
const openHold = async (db, u) => (await rows(db, `select reason from public.lead_agent_holds where user_id = '${u}' and lifted_at is null`))[0]?.reason ?? null;

// Gate, Saturday 2026-12-19 07:10 Phoenix (looks back to Friday)
async function gateChecks(graceSql) {
  const db = await fresh('2026-12-19 14:10:00+00', graceSql);
  const inGrace = (await rows(db, `select user_id from galaxy_operations.lead_new_hire_grace(date '2026-12-19') order by 1`)).map(r => r.user_id);
  assert.ok(inGrace.includes(NEW), 'a hire on day 9 is in their first 14 days');
  assert.ok(inGrace.includes(LATE), 'a hire contracted on 12-15 has 14 days from the contract');
  assert.ok(!inGrace.includes(IMP), 'a roster import is a veteran: no grace');
  assert.ok(!inGrace.includes(VET), 'a veteran has no grace');
  const out = (await rows(db, 'select galaxy_operations.fn_autopilot_production_gate(false) o'))[0].o;
  assert.equal(await openHold(db, NEW), null, 'the day-9 hire\'s autopilot hold is lifted');
  assert.equal(await openHold(db, LATE), null, 'the newly contracted hire is not held');
  assert.equal(await openHold(db, VET), AUTO, 'a veteran with no deal yesterday is held');
  assert.equal(await openHold(db, IMP), AUTO, 'a roster import created 9 days ago is held like any veteran');
  assert.equal(await openHold(db, SOLD), null, 'a veteran who sold yesterday is not held');
  assert.equal(await openHold(db, PAUSED), AUTO, 'a hold the owner set by hand (lead view paused) stays');
  assert.ok(!out.names.includes('New Hire') && !out.names.includes('Late Contract'), 'neither hire is on the paused list');
}

// Sweep, Thursday 2026-12-17 23:45 Central (counts Mon-Thu)
async function sweepChecks(sweepSql) {
  const db = await fresh('2026-12-18 05:45:00+00', grace, sweepSql);
  const out = (await rows(db, 'select galaxy_operations.no_sale_sweep() o'))[0].o;
  const off = (await rows(db, `select a.display_name n from galaxy_operations.no_sale_removals x join public.agents a on a.user_id = x.user_id
      where x.week_start = date '2026-12-14' order by 1`)).map(r => r.n);
  assert.deepEqual(off, ['Veteran Holder'], 'the week-one hire keeps their leads; the veteran holder with no deal comes off');
  assert.equal((await rows(db, `select count(*)::int c from public.lead_bundle_grants where user_id = '${WEEK1}' and revoked_at is null`))[0].c, 1,
    'the week-one hire still holds their pack');
  assert.equal(out.removed.length, 1);
}

// One-time lift in the migration
async function liftChecks() {
  const db = await fresh('2026-12-19 14:10:00+00');
  await db.exec(`insert into public.lead_agent_holds(user_id, reason) values ('${VET}', '${AUTO}'), ('${LATE}', 'Owner pause: review calls');`);
  await db.exec(lift);
  assert.equal(await openHold(db, NEW), null, 'one-time lift releases the hire in grace');
  assert.equal(await openHold(db, VET), AUTO, 'one-time lift leaves a veteran\'s hold');
  assert.equal(await openHold(db, PAUSED), AUTO, 'one-time lift leaves an owner pause');
  assert.equal(await openHold(db, LATE), 'Owner pause: review calls', 'one-time lift only touches autopilot holds');
  await db.exec(lift); // idempotent
  assert.equal((await rows(db, `select count(*)::int c from public.lead_agent_holds where lifted_at is not null`))[0].c, 1, 'a second run changes nothing');
}

await gateChecks(grace);
await sweepChecks(sweep);
await liftChecks();
await assert.rejects(gateChecks(noGrace), /day-9 hire|first 14 days/, 'the old rule (no 14-day grace) must fail');
await assert.rejects(sweepChecks(noGraceSweep), /week-one hire keeps/, 'a sweep without the grace clause must fail');
console.log('new-hire lead grace: gate, sweep and one-time lift pass; both mutants fail');
