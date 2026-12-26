// Disposable PostgreSQL with a movable clock. Thanksgiving, Christmas and New Year's Day never cost an agent leads.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-days-off-never-count.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const sql = readFileSync(process.env.FIX_SQL ?? "supabase/migrations/20261224111500_days_off_never_count.sql", "utf8");
const db = new PGlite();
const id = (n) => "44444444-1000-4000-8000-" + String(n).padStart(12, "0");
const [ONE, TWO] = [id(1), id(2)];

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema galaxy_operations; create schema test;
  create table test.t(at timestamptz); insert into test.t values (now());
  create function test.clock() returns timestamptz language sql stable as $$ select at from test.t $$;
  create table public.system_settings(key text, value text);
  create table public.agents(id uuid, user_id uuid, display_name text, created_at timestamptz, canonical_agent_id uuid, status text);
  create table public.lead_bundle_grants(user_id uuid, revoked_at timestamptz, bundle_id uuid, granted_at timestamptz);
  create table public.lead_bundles(id uuid, archived_at timestamptz);
  create table public.lead_bundle_items(bundle_id uuid, removed_at timestamptz, status text, status_by uuid, status_at timestamptz);
  create table public.lead_bundle_events(actor uuid, user_id uuid, bundle_id uuid, item_id uuid, action text, detail jsonb, at timestamptz);
  create table public.lead_item_recordings(user_id uuid, bundle_id uuid, created_at timestamptz);
  create table public.lead_agent_holds(user_id uuid, held_at timestamptz, reason text, lifted_at timestamptz);
  create table public.deals(id uuid, agent_id uuid, posted_at timestamptz, duplicate_of_deal_id uuid, status text);
  create table public.deal_comp_splits(deal_id uuid, partner_agent_id uuid);
  create table public.v_production_canonical(agent_id uuid, posted_date date, origin text);
  create table public.v_agent_canonical_map(agent_id uuid, canonical_agent_id uuid);
  create table galaxy_operations.lead_removal_runs(id bigint, reason text);
  create table galaxy_operations.no_sale_removals(id bigserial, user_id uuid, week_start date, missed_days date[], run_id bigint,
    restored_at timestamptz, restore_note text);
  create function galaxy_operations.lead_view_paused(uuid) returns boolean language sql as $$ select false $$;
  create function galaxy_operations.fresh_lead_allocation_paused(uuid) returns boolean language sql as $$ select false $$;
  create function galaxy_operations.lead_recipient_available(uuid) returns boolean language sql as $$ select true $$;
  create function galaxy_operations.lead_removal_restore(bigint) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function galaxy_operations.lead_remove_all_as(uuid, text, uuid, text) returns jsonb language sql as $$ select '{"removal_run": 1}'::jsonb $$;
  insert into public.agents values ('${ONE}', '${ONE}', 'One', '2026-01-05', null, 'active'), ('${TWO}', '${TWO}', 'Two', '2026-01-05', null, 'active');
  insert into public.lead_bundle_grants values ('${ONE}', null), ('${TWO}', null);
`);
await db.exec(sql.replaceAll("now()", "test.clock()"));

const at = (t) => db.query("update test.t set at = $1", [t]);
const sales = async (rows) => {
  await db.exec("delete from public.v_production_canonical; delete from public.deals; delete from galaxy_operations.no_sale_removals");
  for (const [who, day] of rows) {
    await db.query("insert into public.v_production_canonical values ($1, $2, 'native')", [who, day]);
    await db.query("insert into public.deals values (gen_random_uuid(), $1, ($2 || ' 12:00-07')::timestamptz, null, 'submitted')", [who, day]);
  }
};
const removed = async () => (await db.query("select galaxy_operations.no_sale_sweep(true) r")).rows[0].r.removed.map((x) => x.name).sort();
const held = async () => (await db.query("select galaxy_operations.fn_autopilot_production_gate(true) r")).rows[0].r.names ?? [];

// The Christmas week run, 11:45 PM Central on Friday Dec 25.
const week = [[ONE, "2026-12-22"], [ONE, "2026-12-23"], [ONE, "2026-12-24"], [TWO, "2026-12-22"], [TWO, "2026-12-23"], [TWO, "2026-12-24"]];
await sales(week);
await at("2026-12-25 23:45-06");
assert.deepEqual(await removed(), [], "Christmas is not a second missed day");
await sales([...week.slice(0, 3), [TWO, "2026-12-24"]]);
assert.deepEqual(await removed(), ["Two"], "two real missed days in Christmas week still count");

// An ordinary Friday is unchanged.
await sales([[ONE, "2026-12-15"], [ONE, "2026-12-16"], [ONE, "2026-12-17"], [TWO, "2026-12-14"], [TWO, "2026-12-15"], [TWO, "2026-12-16"], [TWO, "2026-12-17"]]);
await at("2026-12-18 23:45-06");
assert.deepEqual(await removed(), ["One"], "an ordinary Friday still counts");

// The morning gate. Saturday and Monday after Christmas look back to Thursday.
await sales([[ONE, "2026-12-24"]]);
for (const t of ["2026-12-26 08:00-07", "2026-12-28 08:00-07"]) {
  await at(t);
  assert.deepEqual(await held(), ["Two"], `${t}: a Dec 24 sale carries over Christmas, no sale is still held`);
}
await sales([[TWO, "2026-12-25"]]);
await at("2026-12-26 08:00-07");
assert.deepEqual(await held(), ["One"], "a Christmas sale still counts for the agent");
await sales([[ONE, "2026-12-17"], [TWO, "2026-12-18"]]);
await at("2026-12-19 08:00-07");
assert.deepEqual(await held(), ["One"], "an ordinary Saturday looks back one day");

// The 48-hour inactivity clock stands still on a day off.
await db.exec(`delete from public.lead_bundle_grants; delete from public.lead_agent_holds;
  insert into public.lead_bundles values ('${ONE}', null);
  insert into public.lead_bundle_items values ('${ONE}', null, 'new', null, null)`);
const reclaim = async (worked) => {
  await db.exec("delete from public.lead_bundle_grants; delete from public.lead_bundle_events");
  await db.query("insert into public.lead_bundle_grants values ($1, null, $1, '2026-11-01')", [ONE]);
  await db.query("insert into public.lead_bundle_events values ($1, $1, $1, $1, 'dial_tap', '{}', $2)", [ONE, worked]);
  return (await db.query("select reclaim_at r from galaxy_operations.website_lead_inactivity")).rows[0].r.toISOString();
};
for (const [worked, due, why] of [
  ["2026-12-23T18:15:18Z", "2026-12-26T18:15:18.000Z", "worked Dec 23: Christmas adds a full day"],
  ["2026-12-24T20:00:00Z", "2026-12-27T20:00:00.000Z", "worked Christmas Eve: Christmas adds a full day"],
  ["2026-12-25T18:00:00Z", "2026-12-28T06:00:00.000Z", "worked at noon on Christmas: 48 hours from midnight"],
  ["2026-12-23T05:00:00Z", "2026-12-25T05:00:00.000Z", "48 hours up before Christmas starts: unchanged"],
  ["2026-12-26T18:00:00Z", "2026-12-28T18:00:00.000Z", "worked after Christmas: unchanged"],
  ["2026-12-15T18:00:00Z", "2026-12-17T18:00:00.000Z", "an ordinary week: unchanged"],
]) assert.equal(await reclaim(worked), due, why);

const off = async (d) => (await db.query("select public.agency_day_off($1) o", [d])).rows[0].o;
for (const d of ["2026-11-26", "2026-12-25", "2027-01-01", "2027-11-25"]) assert.equal(await off(d), true, d);
for (const d of ["2026-11-19", "2026-11-27", "2026-12-24", "2026-12-26", "2026-12-31"]) assert.equal(await off(d), false, d);

console.log("PASS days-off-never-count");
