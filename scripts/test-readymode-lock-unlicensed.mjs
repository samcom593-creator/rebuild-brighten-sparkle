// Disposable PostgreSQL. Pins who the ReadyMode seat keeper locks.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-readymode-lock-unlicensed.mjs
//
// Rule being pinned (Sam, 2026-12-08): a ReadyMode login whose person holds no insurance licence is locked, like a
// terminated or banned person's login. One switch turns the rule off; an exception list keeps a named person on.
// A manager, a login that resolves to nobody, and a person with any licensed row are never locked for it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const agent = (n) => "33333333-1000-4000-8000-" + String(n).padStart(12, "0");
const user = (n) => "44444444-1000-4000-8000-" + String(n).padStart(12, "0");

await db.exec(`
  create schema auth;
  create table auth.users(id uuid primary key, banned_until timestamptz);
  create table public.system_settings(key text primary key, value text);
  create table public.agents(id uuid primary key, user_id uuid, status text not null default 'active', is_deactivated boolean,
    license_status text not null default 'licensed', canonical_agent_id uuid);
  create table public.readymode_agent_aliases(agent_raw text primary key, person_type text, agent_id uuid);
  create table public.agent_access_suspensions(user_id uuid, lifted_at timestamptz);
  create table public.user_roles(user_id uuid, role text);
`);
await db.exec(readFileSync(new URL("../supabase/migrations/20261208170456_readymode_lock_unlicensed_logins.sql", import.meta.url), "utf8"));

// login name, licence status, and what makes the person special
const people = [
  { n: 1, login: "Lic", lic: "licensed" },
  { n: 2, login: "Unlic", lic: "unlicensed" },
  { n: 3, login: "Boss", lic: "unlicensed", role: "manager" },
  { n: 4, login: "Cleared", lic: "unlicensed" },                      // on the exception list
  { n: 5, login: "Dup", lic: "unlicensed", licensedTwin: true },      // same person also has a licensed row
  { n: 6, login: "Gone", lic: "licensed", status: "terminated" },
  { n: 7, login: "GoneUnlic", lic: "unlicensed", status: "terminated" },
  { n: 8, login: "Staff", lic: "unlicensed", aliasType: "staff" },    // the login is not an agent's
  { n: 9, login: "Waiting", lic: "pending" },
];
for (const p of people) {
  await db.query("insert into auth.users(id) values ($1)", [user(p.n)]);
  await db.query("insert into public.agents(id, user_id, status, license_status) values ($1,$2,$3,$4)", [agent(p.n), user(p.n), p.status ?? "active", p.lic]);
  await db.query("insert into public.readymode_agent_aliases values ($1,$2,$3)", [p.login.toLowerCase(), p.aliasType ?? "agent", agent(p.n)]);
  if (p.role) await db.query("insert into public.user_roles values ($1,$2)", [user(p.n), p.role]);
  if (p.licensedTwin) await db.query("insert into public.agents(id, user_id, license_status) values ($1,$2,'licensed')", [agent(100 + p.n), user(p.n)]);
}
const accounts = JSON.stringify([...people.map((p) => ({ uid: String(p.n), name: p.login })), { uid: "50", name: "Nobody" }]);
const setting = (key, value) => db.query("insert into public.system_settings(key, value) values ($1,$2) on conflict (key) do update set value = excluded.value", [key, value]);
const locks = async () => Object.fromEntries((await db.query("select rm_name, reason from public.fn_readymode_accounts_to_lock($1::jsonb)", [accounts])).rows.map((r) => [r.rm_name, r.reason]));

// The migration ships the rule switched on with an empty exception list.
assert.deepEqual((await db.query("select key, value from public.system_settings order by key")).rows,
  [{ key: "dialer_seat_lock_unlicensed", value: "true" }, { key: "dialer_unlicensed_allow", value: "" }], "settings the migration seeds");

await setting("dialer_unlicensed_allow", ` ${agent(4)} , ${agent(999)}`);
assert.deepEqual(await locks(), {
  Unlic: "no insurance license",
  Gone: "terminated",
  GoneUnlic: "terminated, no insurance license",
}, "rule on");

// Taking the name off the exception list locks that login too.
await setting("dialer_unlicensed_allow", "");
assert.equal((await locks()).Cleared, "no insurance license", "exception removed");

// Switch off (or missing): only the older reasons lock anyone.
for (const off of ["false", "", "TRUE"]) {
  await setting("dialer_seat_lock_unlicensed", off);
  assert.deepEqual(await locks(), { Gone: "terminated", GoneUnlic: "terminated" }, `switch "${off}"`);
}
await db.query("delete from public.system_settings where key = 'dialer_seat_lock_unlicensed'");
assert.deepEqual(await locks(), { Gone: "terminated", GoneUnlic: "terminated" }, "switch row missing");

console.log("readymode lock rule, no licence: 6 checks passed");
