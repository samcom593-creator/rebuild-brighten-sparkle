import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema galaxy_operations; create schema extensions;
  create table carriers (id uuid primary key, name text);
  create table deals (id uuid primary key, carrier_id uuid, policy_number text);
  create table outbox_events (
    id serial primary key, aggregate_type text, aggregate_id uuid, event_type text, destination text,
    status text default 'pending', attempts int default 0, available_at timestamptz default now(),
    locked_at timestamptz, processed_at timestamptz, last_error_redacted text,
    created_at timestamptz default now(), updated_at timestamptz);
  create table galaxy_operations.deal_boards (day date, source_key text, policy_key text, publish_board boolean);
  create table runs (n int);
  create function run_automation_job(text,text,jsonb) returns uuid language sql as
    $$ insert into public.runs values (1); select '00000000-0000-0000-0000-00000000000f'::uuid $$;
  create function queue_daily_deal_boards() returns void language sql as $$ select $$;
`);
await db.exec(await readFile(new URL("../supabase/migrations/20261231143000_one_sale_one_post.sql", import.meta.url), "utf8"));

const deal = "10000000-0000-0000-0000-000000000001";
const today = "(now() at time zone 'America/Phoenix')::date";
const key = "encode(sha256(convert_to('" + deal + "','UTF8')),'hex')";
const policy = "encode(sha256(convert_to('ethos|ab1','UTF8')),'hex')";
const board = (o = {}) => `insert into galaxy_operations.deal_boards values
  (${o.day ?? today}, ${o.source ?? key}, ${o.policy ?? "null"}, ${o.publish ?? true});`;
const last = (status, age = "1 minute", dest = "slack") => `insert into outbox_events(event_type,destination,status,created_at)
  values ('production.daily_leaderboard','${dest}','${status}',now()-interval '${age}');`;
const sale = (o = {}) => `insert into outbox_events(aggregate_type,aggregate_id,event_type,destination,status,attempts)
  values ('${o.type ?? "deal"}','${deal}','deal.posted','${o.dest ?? "slack"}','${o.status ?? "pending"}',${o.attempts ?? 0});`;

async function run(name, setup, want) {
  await db.exec("truncate outbox_events, galaxy_operations.deal_boards, deals, carriers, runs;" + setup);
  await db.query("select run_apex_outbox_dispatch_if_pending()");
  const { rows } = await db.query("select status from outbox_events where event_type='deal.posted' order by id");
  assert.deepEqual(rows.map(r => r.status), want, name);
}
const gone = ["cancelled_retired"], kept = ["pending"];
const mirror = `insert into carriers values ('${deal}',' Ethos '); insert into deals values ('${deal}','${deal}','AB1 ');`;

await run("covered sale is retired", board() + last("pending") + sale(), gone);
await run("covered sale is retired on Discord", board() + last("delivered", "1 day", "discord") + sale({ dest: "discord" }), gone);
await run("carrier copy matches by policy", mirror + board({ source: "'x'", policy }) + last("delivered") + sale(), gone);
await run("no board: sale posts", last("delivered") + sale(), kept);
await run("someone else's board: sale posts", mirror + board({ source: "'x'", policy: "'y'" }) + last("delivered") + sale(), kept);
await run("unpublished board: sale posts", board({ publish: false }) + last("delivered") + sale(), kept);
await run("another day's board: sale posts", board({ day: today + "-1" }) + last("delivered") + sale(), kept);
await run("last board failed: sale posts", board() + last("delivered", "1 hour") + last("dead_letter") + sale(), kept);
await run("last board is stuck: sale posts", board() + last("processing", "11 minutes") + sale(), kept);
await run("board never sent here: sale posts", board() + last("delivered", "1 minute", "discord") + sale(), kept);
await run("email is untouched", board() + last("delivered") + last("delivered", "1 minute", "email") + sale({ dest: "email" }), kept);
await run("a sale already tried is untouched", board() + last("delivered") + sale({ status: "failed", attempts: 1 }) + sale({ attempts: 1 }), ["failed", "pending"]);

await run("a finished sale post is untouched", board() + last("delivered") + sale({ status: "delivered" }), ["delivered"]);

await run("dispatcher still runs for the board", board() + last("pending") + sale(), gone);
assert.equal((await db.query("select * from runs")).rows.length, 1);
await run("nothing left to send: dispatcher stays off", board() + last("delivered") + sale(), gone);
assert.equal((await db.query("select * from runs")).rows.length, 0);

await db.exec("alter table galaxy_operations.deal_boards rename to gone;");
await db.exec("truncate outbox_events, runs;" + sale());
await db.query("select run_apex_outbox_dispatch_if_pending()");
assert.equal((await db.query("select * from runs")).rows.length, 1, "a broken check never stops the dispatcher");
await db.close();
console.log("One sale, one post: covered sales retire; every fallback still posts.");
