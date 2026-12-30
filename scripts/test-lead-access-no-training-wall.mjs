// Disposable PostgreSQL. Runs the production lead gate against a small truth table.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-access-no-training-wall.mjs
//
// Rule being pinned (Sam, 2026-12-09): nothing about training or licence paperwork stands in
// front of My Leads. On 2026-12-09 the 200-lead rule emptied an agent's account while he was
// dialing and the gate then told him to finish the sales course. The page now opens for anyone
// cleared onto the team whose leads the owner has not paused, with or without leads in the
// account, on either track. Who gets leads is decided where leads are handed out, not here.
// What a person with no licence loses is the ReadyMode login (test-readymode-lock-unlicensed.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const id = (n) => "22222222-1000-4000-8000-" + String(n).padStart(12, "0");
const OLD_REFUSAL = "Verify your insurance license and complete the required sales course to open Leads.";

// Every dependency of the gate reads one fixture row, so the functions under
// test are the only production logic in play.
await db.exec(`
  create schema auth; create schema galaxy_operations;
  create table public.people(
    user_id uuid primary key, admitted boolean not null, track text, owner boolean not null default false,
    sale boolean not null default false, verified boolean not null default false, on_file boolean not null default false,
    passed integer not null default 0, assigned boolean not null default false, paused boolean not null default false);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function public.galaxy_workspace_admitted() returns boolean language sql stable as
    $$ select coalesce((select admitted from public.people where user_id = auth.uid()), false) $$;
  create function public.is_sam() returns boolean language sql stable as
    $$ select coalesce((select owner from public.people where user_id = auth.uid()), false) $$;
  create function galaxy_operations.has_assigned_leads(p uuid) returns boolean language sql stable as
    $$ select coalesce((select assigned from public.people where user_id = p), false) $$;
  create function galaxy_operations.lead_view_paused(p uuid) returns boolean language sql stable as
    $$ select coalesce((select paused from public.people where user_id = p), false) $$;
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
  -- Stand-in for the request gate: only its shape around the lead refusal matters here.
  create function public.galaxy_require_workspace() returns void language plpgsql stable set search_path='' as $fn$
  begin
    if not public.galaxy_workspace_admitted() then
      raise insufficient_privilege using message='Your application is awaiting team access.';
    end if;
    if not public.galaxy_leads_admitted() then
      raise insufficient_privilege using message='${OLD_REFUSAL}';
    end if;
  end $fn$;
`);
const migration = readFileSync(new URL("../supabase/migrations/20261209175317_lead_access_no_training_wall.sql", import.meta.url), "utf8");
await db.exec(migration);

const open = { allowed: true, license_required: false, course_required: false };
const cases = [
  { n: 1, why: "the 2026-12-09 lockout: licensed track, licence not verified, no sale, course 5 of 6, account just emptied",
    row: { admitted: true, track: "licensed", passed: 5 }, want: { ...open, course_complete: false, course_passed_count: 5 } },
  { n: 2, why: "licensed track, nothing done at all, empty account",
    row: { admitted: true, track: "licensed" }, want: { ...open, license_verified: false, has_recorded_sale: false } },
  { n: 3, why: "licensed track, prior sale, licence not verified, empty account",
    row: { admitted: true, track: "licensed", sale: true }, want: { ...open, has_recorded_sale: true } },
  { n: 4, why: "unlicensed track, no sale, course not started, empty account",
    row: { admitted: true, track: "unlicensed" }, want: open },
  { n: 5, why: "unlicensed track with leads handed in",
    row: { admitted: true, track: "unlicensed", assigned: true }, want: { ...open, assigned_leads: true } },
  { n: 6, why: "verified, course finished: the facts Home coaches from are still reported",
    row: { admitted: true, track: "licensed", verified: true, passed: 6 },
    want: { ...open, license_verified: true, course_complete: true, course_passed_count: 6 } },
  { n: 7, why: "licence on file counts as verified for a producer",
    row: { admitted: true, track: "licensed", sale: true, on_file: true }, want: { ...open, license_verified: true, license_on_file: true } },
  { n: 8, why: "not cleared onto the team stays out, whatever else is true",
    row: { admitted: false, track: "licensed", sale: true, verified: true, passed: 6, assigned: true },
    want: { allowed: false, workspace_eligible: false } },
  { n: 9, why: "paused by the owner stays out, even holding leads",
    row: { admitted: true, track: "licensed", sale: true, verified: true, passed: 6, assigned: true, paused: true },
    want: { allowed: false, paused_by_owner: true, workspace_eligible: true } },
  { n: 10, why: "paused with an empty account is told it is a pause, not training",
    row: { admitted: true, track: "unlicensed", paused: true },
    want: { allowed: false, paused_by_owner: true, license_required: false, course_required: false } },
  { n: 11, why: "owner", row: { admitted: true, track: null, owner: true }, want: open },
  { n: 12, why: "a pause row on the owner's own account does not lock the owner out",
    row: { admitted: true, track: null, owner: true, paused: true }, want: { ...open, paused_by_owner: false } },
];

for (const c of cases) {
  const r = { admitted: false, track: null, owner: false, sale: false, verified: false, on_file: false, passed: 0, assigned: false, paused: false, ...c.row };
  await db.query("insert into public.people values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [id(c.n), r.admitted, r.track, r.owner, r.sale, r.verified, r.on_file, r.passed, r.assigned, r.paused]);
}

async function as(n) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [n === null ? "" : id(n)]);
  const { rows } = await db.query("select public.galaxy_lead_access() as gate, public.galaxy_leads_admitted() as admitted");
  return rows[0];
}
async function refusal() {
  try { await db.query("select public.galaxy_require_workspace()"); return null; } catch (error) { return error.message; }
}

for (const c of cases) {
  const { gate, admitted } = await as(c.n);
  for (const [key, value] of Object.entries(c.want)) assert.equal(gate[key], value, `case ${c.n} (${c.why}): ${key}`);
  // The short check every lead request runs must never disagree with the full answer.
  assert.equal(admitted, gate.allowed, `case ${c.n} (${c.why}): the request check disagrees with the gate`);
  // The whole rule, stated once: cleared onto the team and not paused by the owner.
  assert.equal(gate.allowed, gate.workspace_eligible && !gate.paused_by_owner, `case ${c.n} (${c.why}): something else decided access`);
  // Nobody is ever sent to the course or the licence form from My Leads again.
  assert.equal(gate.course_required, false, `case ${c.n}: the course is asked for`);
  assert.equal(gate.license_required, false, `case ${c.n}: a licence is asked for`);
  // The same consistency rule the app already open in browsers applies before trusting the answer (useLeadAccess).
  for (const key of ["allowed", "workspace_eligible", "license_verified", "license_required", "course_complete", "course_required", "has_recorded_sale"]) {
    assert.equal(typeof gate[key], "boolean", `case ${c.n}: ${key} is missing`);
  }
  assert.ok(Number.isInteger(gate.course_passed_count) && gate.course_passed_count >= 0 && gate.course_passed_count <= 6, `case ${c.n}: course count`);
}

const signedOut = await as(null);
assert.equal(signedOut.gate.allowed, false, "signed out");
assert.equal(signedOut.gate.workspace_eligible, false, "signed out");
assert.equal(signedOut.admitted, false, "signed out");

// A direct lead request from someone the owner paused is refused for the true reason.
await as(1);
assert.equal(await refusal(), null, "the agent from the 2026-12-09 lockout reaches his leads");
await as(8);
assert.match(await refusal(), /awaiting team access/);
await as(9);
assert.match(await refusal(), /Your leads are paused/);
const body = (await db.query("select pg_get_functiondef('public.galaxy_require_workspace()'::regprocedure) as d")).rows[0].d;
assert.ok(!body.includes(OLD_REFUSAL), "the request gate still blames the licence and the course");
assert.ok(body.includes("awaiting team access"), "the rest of the request gate was not kept");

// Applying it twice changes nothing.
await db.exec(migration);
assert.match(await refusal(), /Your leads are paused/);

console.log(`lead access, no training wall: ${cases.length + 1} people and the request gate passed`);
