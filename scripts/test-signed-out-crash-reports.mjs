#!/usr/bin/env node
// Signed-out visitors can report a crash, no report keeps a sign-in token, and a flood stops at 100.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const migration = readFileSync(new URL("../supabase/migrations/20261224171500_signed_out_crash_reports.sql", import.meta.url), "utf8");
const db = new PGlite();
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

await db.exec(`
  create role anon; create role authenticated;
  create schema auth; create schema galaxy_operations;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select current_setting('t.role', true) $$;
  grant usage on schema auth, public to anon, authenticated;
  create table public.error_logs (id uuid primary key default gen_random_uuid(), user_id uuid, error_message text not null,
    component_stack text, url text, created_at timestamptz not null default now());
  alter table public.error_logs enable row level security;
  create policy "Authenticated users can insert error logs" on public.error_logs for insert with check (auth.uid() is not null);
  grant insert, select on public.error_logs to anon, authenticated;
  insert into public.error_logs(error_message, url) values ('old', 'https://x.org/dashboard#access_token=SECRET&refresh_token=SECRET');
`);
const as = async (role, uid, sql, args = []) => {
  await db.exec(`select set_config('t.role','${role}',false), set_config('t.uid','${uid}',false); set role ${role}`);
  try { return await db.query(sql, args); } finally { await db.exec("reset role; select set_config('t.role','',false), set_config('t.uid','',false)"); }
};
const add = (role, uid, message, url, user = null) =>
  as(role, uid, "insert into public.error_logs(error_message, url, user_id) values ($1, $2, $3)", [message, url, user]);
const row = async (message) => (await db.query("select * from public.error_logs where error_message = $1", [message])).rows[0];

// The bug: refused today.
await assert.rejects(add("anon", "", "before", "https://x.org/apply"), /row-level security/);

await db.exec(migration);
await db.exec(migration); // safe to run twice

assert.equal((await row("old")).url, "https://x.org/dashboard", "saved reports lose their tokens");

await add("anon", "", "apply crash", "https://x.org/apply?email=a@b.co&token=SECRET#access_token=SECRET");
assert.equal((await row("apply crash")).url, "https://x.org/apply");
assert.equal((await row("apply crash")).user_id, null);

await add("anon", "", "invite", "https://x.org/hire/h9JBN9cI1zPNOW9xunXyVdU0JeDy67Bo/start");
assert.equal((await row("invite")).url, "https://x.org/hire/:id/start");
await add("anon", "", "plain", "https://x.org/dashboard/settings/notifications-and-preferences");
assert.equal((await row("plain")).url, "https://x.org/dashboard/settings/notifications-and-preferences");

await add("anon", "", "spoof", "https://x.org/login", A);
assert.equal((await row("spoof")).user_id, null, "a signed-out visitor cannot file a report under someone's name");
await add("authenticated", A, "signed in", "https://x.org/dashboard?tab=1");
assert.equal((await row("signed in")).user_id, A);
await add("authenticated", A, "other name", "https://x.org/dashboard", B);
assert.equal((await row("other name")).user_id, A);
await add("anon", "", "x".repeat(5000), null);
assert.equal((await db.query("select max(length(error_message)) n from public.error_logs")).rows[0].n, 2000);

assert.equal((await as("anon", "", "select count(*)::int n from public.error_logs")).rows[0].n, 0, "signed-out visitors still read nothing");

for (let i = 0; i < 120; i++) await add("anon", "", "flood", "https://x.org/apply");
const signedOut = (await db.query("select count(*)::int n from public.error_logs where user_id is null")).rows[0].n;
assert.equal(signedOut, 100, "a flood stops at 100");
await add("authenticated", A, "during flood", "https://x.org/dashboard");
assert.ok(await row("during flood"), "agents can still report during a flood");
console.log("PASS signed-out crash reports");
