#!/usr/bin/env node
// check-signin-code-gate (lockdown 2026-12-08)
// The emailed sign-in code is enforced in ONE place: public.galaxy_require_workspace, the PostgREST
// pre-request. Migration 20261209010100 patched it in. Any later migration that redefines that function
// with `create or replace` replaces the whole body, so a copy taken from an older migration silently drops
// the code check and every stolen password opens the CRM again. This guard fails when a migration at or
// after the lockdown redefines the gate without calling galaxy_session_verified().
// Also guards the other two lockdown locks against the same copy-from-old-migration regression:
// sellable_leads_match must not be re-granted to authenticated, and crm_agents_export must stay admin-only.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = "supabase/migrations";
const LOCKDOWN = "20261209010000";
const files = readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) >= LOCKDOWN).sort();
const problems = [];
for (const f of files) {
  const sql = readFileSync(join(DIR, f), "utf8").replace(/--[^\n]*/g, "");
  if (/create\s+or\s+replace\s+function\s+public\.galaxy_require_workspace\s*\(/i.test(sql)
      && !/galaxy_session_verified\s*\(\s*\)/i.test(sql)) {
    problems.push(`${f}: redefines galaxy_require_workspace without the sign-in code check (galaxy_session_verified())`);
  }
  if (/grant\s+execute\s+on\s+function\s+public\.sellable_leads_match[^;]*\bto\b[^;]*\b(authenticated|anon|public)\b/i.test(sql)) {
    problems.push(`${f}: grants sellable_leads_match (the whole lead book) to signed-in or anonymous callers`);
  }
  if (/create\s+or\s+replace\s+function\s+public\.crm_agents_export\s*\(/i.test(sql) && !/apex_is_admin\s*\(\s*\)/i.test(sql)) {
    problems.push(`${f}: redefines crm_agents_export without the admin-only filter`);
  }
}
if (process.argv.includes("--selftest")) {
  const bad = "create or replace function public.galaxy_require_workspace() returns void as $$ begin end $$;";
  const good = bad.replace("begin end", "begin perform public.galaxy_session_verified(); end");
  const re = /create\s+or\s+replace\s+function\s+public\.galaxy_require_workspace\s*\(/i;
  const ok = re.test(bad) && !/galaxy_session_verified\s*\(\s*\)/.test(bad) && /galaxy_session_verified\s*\(\s*\)/.test(good);
  console.log(ok ? "check:signin-code-gate --selftest — both directions pass" : "selftest FAILED");
  process.exit(ok ? 0 : 1);
}
if (problems.length) {
  console.error(`check:signin-code-gate FAILED (${problems.length}):\n  ${problems.join("\n  ")}`);
  console.error("Start a redefinition from the LIVE body (pg_get_functiondef), not an older migration file.");
  process.exit(1);
}
console.log(`check:signin-code-gate — ${files.length} migration(s) since the lockdown keep the code check and lead/roster locks.`);
