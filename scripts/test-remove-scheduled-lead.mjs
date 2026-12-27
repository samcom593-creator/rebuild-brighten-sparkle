// Disposable PostgreSQL. A scheduled lead survives a bulk pull, but leaves when the owner removes that one lead.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-remove-scheduled-lead.mjs
// KEEPER_SQL and FIX_SQL can point at other copies of the two migrations.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const keeper = process.env.KEEPER_SQL ?? "supabase/migrations/20261223234500_scheduled_leads_stay_and_remind.sql";
const fix = process.env.FIX_SQL ?? "supabase/migrations/20261223235500_remove_one_scheduled_lead.sql";
const hasKeeper = existsSync(keeper);
const db = new PGlite();
const id = (n) => "33333333-1000-4000-8000-" + String(n).padStart(12, "0");
const [agent, owner, pack] = [id(1), id(2), id(3)];

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create schema galaxy_operations; create schema cron;
  create function auth.uid() returns uuid language sql as $$ select '${owner}'::uuid $$;
  create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
  create function public.can_view_sold_calls() returns boolean language sql as $$ select true $$;
  create function galaxy_operations.lead_view_paused(uuid) returns boolean language sql as $$ select false $$;
  create function galaxy_operations.lead_scorecard() returns table(user_id uuid, worked_since int, handed int, sales int, last_sale_at timestamptz)
    language sql as $$ select '${agent}'::uuid, 0, 3, 0, null::timestamptz $$;
  create table public.agents(user_id uuid, display_name text, status text, is_deactivated boolean);
  create table public.lead_bundles(id uuid primary key default gen_random_uuid(), name text, format text, criteria jsonb, note text,
    created_by uuid, created_at timestamptz default now(), archived_at timestamptz);
  create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_by uuid,
    note text, granted_at timestamptz default now(), revoked_at timestamptz, revoked_by uuid);
  create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, status text, callback_at timestamptz,
    attrs jsonb, removed_at timestamptz, first_name text, last_name text, state text);
  create table public.lead_bundle_events(bundle_id uuid, item_id uuid, user_id uuid, actor uuid, action text, detail jsonb);
  create table public.notifications(user_id uuid, title text, body text, type text, priority text, link text, metadata jsonb);
  create table public.lead_agent_holds(user_id uuid, held_by uuid, reason text, held_at timestamptz default now(), lifted_at timestamptz);
  create unique index on public.lead_agent_holds(user_id) where lifted_at is null;
  create table galaxy_operations.lead_removal_runs(id bigserial primary key, user_id uuid, kind text, reason text, actor uuid,
    worked_since_sale int, handed int, sales int, last_sale_at timestamptz, leads_returned int, packs_closed int, shared_packs_left int);
  create table galaxy_operations.lead_removal_packs(run_id bigint, grant_id uuid, bundle_id uuid, closed boolean);
  create table galaxy_operations.lead_removal_items(run_id bigint, item_id uuid, bundle_id uuid, status text);
  insert into public.agents values ('${agent}', 'Test Agent', 'active', false);
  insert into public.lead_bundles(id, name, criteria) values ('${pack}', 'Pack', '{}');
  insert into public.lead_bundle_grants(bundle_id, user_id) values ('${pack}', '${agent}');
  insert into public.lead_bundle_items(id, bundle_id, status, callback_at) values
    ('${id(11)}', '${pack}', 'appointment', now() + interval '1 day'),
    ('${id(12)}', '${pack}', 'callback', now() + interval '1 day'),
    ('${id(13)}', '${pack}', 'new', null);
`);
if (hasKeeper) await db.exec(readFileSync(keeper, "utf8"));
await db.exec(readFileSync(fix, "utf8"));

const live = async (n) => (await db.query("select removed_at is null live from public.lead_bundle_items where id = $1", [id(n)])).rows[0].live;

// By hand: the one lead goes, and the answer is true.
const one = (await db.query("select public.lead_bundle_remove_item($1) r", [id(11)])).rows[0].r;
assert.equal(one.removed, true);
assert.equal(await live(11), false, "a scheduled lead the owner removed by hand must leave");
assert.equal(await live(12), true, "the other scheduled lead is untouched");

// The release never outlives the one removal, even inside a longer transaction.
await db.exec("begin");
await db.query("select public.lead_bundle_remove_item($1)", [id(11)]);
assert.notEqual((await db.query("select current_setting('galaxy.release_scheduled', true) s")).rows[0].s, "on");
await db.exec("commit");

// In bulk: the appointment stays, and only leads that left are counted.
const all = (await db.query("select galaxy_operations.lead_remove_all_as($1, 'test', $2, 'owner') r", [agent, owner])).rows[0].r;
assert.equal(await live(12), hasKeeper, "a bulk pull keeps an upcoming callback");
assert.equal(await live(13), false);
assert.equal(all.leads_returned, hasKeeper ? 1 : 2, "count only the leads that left");

console.log(`PASS remove-scheduled-lead (${hasKeeper ? "with" : "without"} the keeper rule)`);
