// Disposable PostgreSQL. Runs the production lead gate against a small truth table.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-access-unlicensed-track.mjs
//
// Rule being pinned (Sam, 2026-12-08): a team member on the unlicensed track is
// never held on a licence before opening My Leads, whether or not leads sit in
// the account at that moment. Licensed-track rules stay as they were. What a person
// with no licence loses is the ReadyMode login (test-readymode-lock-unlicensed.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const id = (n) => "22222222-1000-4000-8000-" + String(n).padStart(12, "0");

// Every dependency of the gate reads one fixture row, so the function under
// test is the only production logic in play.
await db.exec(`
  create schema auth; create schema galaxy_operations;
  create table public.people(
    user_id uuid primary key, admitted boolean not null, track text, owner boolean not null default false,
    sale boolean not null default false, verified boolean not null default false, on_file boolean not null default false,
    passed integer not null default 0, assigned boolean not null default false);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function public.galaxy_workspace_admitted() returns boolean language sql stable as
    $$ select coalesce((select admitted from public.people where user_id = auth.uid()), false) $$;
  create function public.is_sam() returns boolean language sql stable as
    $$ select coalesce((select owner from public.people where user_id = auth.uid()), false) $$;
  create function galaxy_operations.has_assigned_leads(p uuid) returns boolean language sql stable as
    $$ select coalesce((select assigned from public.people where user_id = p), false) $$;
  create function galaxy_operations.required_orientation_track(p uuid) returns text language sql stable as
    $$ select track from public.people where user_id = p $$;
  create function galaxy_operations.orientation_has_recorded_sale(p uuid) returns boolean language sql stable as
    $$ select coalesce((select sale from public.people where user_id = p), false) $$;
  create function galaxy_operations.lead_license_verified(p uuid) returns boolean language sql stable as
    $$ select coalesce((select verified from public.people where user_id = p), false) $$;
  create function galaxy_operations.producer_license_on_file(p uuid) returns boolean language sql stable as
    $$ select coalesce((select on_file from public.people where user_id = p), false) $$;
  create function galaxy_operations.free_sales_passed_count(p uuid) returns integer language sql stable as
    $$ select passed from public.people where user_id = p $$;
`);
await db.exec(readFileSync(new URL("../supabase/migrations/20261208170744_lead_access_unlicensed_track_open_again.sql", import.meta.url), "utf8"));

const cases = [
  // Unlicensed track.
  { n: 1, why: "unlicensed producer with an empty account (after a take-back or the 48-hour reclaim)",
    row: { admitted: true, track: "unlicensed", sale: true },
    want: { allowed: true, license_required: false, course_required: false } },
  { n: 2, why: "unlicensed, no sale, course not finished: held on the course, never on a licence",
    row: { admitted: true, track: "unlicensed", passed: 2 },
    want: { allowed: false, license_required: false, course_required: true } },
  { n: 3, why: "unlicensed, no sale, course finished",
    row: { admitted: true, track: "unlicensed", passed: 6 },
    want: { allowed: true, license_required: false, course_required: true, course_complete: true } },
  { n: 4, why: "unlicensed with leads handed in opens at once",
    row: { admitted: true, track: "unlicensed", assigned: true },
    want: { allowed: true, license_required: false, course_required: false } },
  { n: 5, why: "unlicensed but not cleared onto the team stays out",
    row: { admitted: false, track: "unlicensed", sale: true, passed: 6 },
    want: { allowed: false, workspace_eligible: false } },
  // Licensed track: unchanged.
  { n: 6, why: "licensed track, licence not verified, prior sale: still held on the licence",
    row: { admitted: true, track: "licensed", sale: true },
    want: { allowed: false, license_required: true, license_verified: false } },
  { n: 7, why: "licensed track, course finished, licence not verified: still held on the licence",
    row: { admitted: true, track: "licensed", passed: 6 },
    want: { allowed: false, license_required: true } },
  { n: 8, why: "licensed track, verified, course finished",
    row: { admitted: true, track: "licensed", verified: true, passed: 6 },
    want: { allowed: true, license_required: true, license_verified: true } },
  { n: 9, why: "licensed producer with a licence on file",
    row: { admitted: true, track: "licensed", sale: true, on_file: true },
    want: { allowed: true, license_verified: true, course_required: false } },
  { n: 10, why: "licensed track, unverified, leads handed in (Sam 2026-12-07)",
    row: { admitted: true, track: "licensed", assigned: true },
    want: { allowed: true, license_required: false } },
  { n: 11, why: "owner",
    row: { admitted: true, track: null, owner: true },
    want: { allowed: true, license_required: false, course_required: false } },
];

for (const c of cases) {
  const r = { admitted: false, track: null, owner: false, sale: false, verified: false, on_file: false, passed: 0, assigned: false, ...c.row };
  await db.query("insert into public.people values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id(c.n), r.admitted, r.track, r.owner, r.sale, r.verified, r.on_file, r.passed, r.assigned]);
}

async function access(n) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [n === null ? "" : id(n)]);
  const { rows } = await db.query("select public.galaxy_lead_access() as gate");
  return rows[0].gate;
}

for (const c of cases) {
  const gate = await access(c.n);
  for (const [key, value] of Object.entries(c.want)) assert.equal(gate[key], value, `case ${c.n} (${c.why}): ${key}`);
  // The same consistency rule the app applies before trusting the answer (useLeadAccess).
  if (gate.allowed) {
    assert.equal(gate.workspace_eligible, true, `case ${c.n}: allowed without team access`);
    assert.ok(!(gate.license_required && !gate.license_verified), `case ${c.n}: allowed while still held on a licence`);
    assert.ok(!(gate.course_required && !gate.course_complete), `case ${c.n}: allowed while still held on the course`);
  }
  // Nobody on the unlicensed track is ever asked for a licence.
  if (c.row.track === "unlicensed" && c.row.admitted) assert.equal(gate.license_required, false, `case ${c.n}: licence asked of the unlicensed track`);
}

const signedOut = await access(null);
assert.equal(signedOut.allowed, false, "signed out");
assert.equal(signedOut.workspace_eligible, false, "signed out");

console.log(`lead access, unlicensed track: ${cases.length + 1} cases passed`);
