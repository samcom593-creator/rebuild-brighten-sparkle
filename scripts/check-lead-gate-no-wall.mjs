#!/usr/bin/env node
/**
 * check:lead-gate-no-wall — no migration may put a training or licence wall back in front of My Leads.
 *
 * Three lockouts in three days came out of one fallback in public.galaxy_lead_access():
 *   2026-12-07  agents holding leads were held on a licence check
 *   2026-12-08  unlicensed producers were locked out when a reclaim emptied their accounts
 *   2026-12-09  the 200-lead rule emptied an agent's account mid-dial and the screen told him to
 *               finish the sales course
 * Since 20261209175317 the rule is one line: cleared onto the team and not paused by the owner.
 *
 * What this catches: a migration that defines galaxy_lead_access again from an older copy. That is not
 * hypothetical. PR #255 sat open with the 12-07 definition under a version older than the fix; the deploy
 * lane applies every unapplied file whatever its version, so merging it would have restored the wall on
 * production with every check green.
 *
 * The rule, per file that defines the function and is not one of the six historical files below:
 *   - it must answer 'course_required' and 'license_required' with the literal false
 *   - it must not carry course_needed (the old rule's variable)
 * A new historical-looking file cannot be added to the list without someone reading this comment.
 *
 * What it cannot see: a migration that edits the live function's text in place (replace() on
 * pg_get_functiondef). scripts/test-lead-access-no-training-wall.mjs pins the behaviour for those.
 */
import fs from "node:fs";
import path from "node:path";

const HISTORICAL = new Set([
  "20261204145000_lead_training_access.sql",
  "20261207164632_galaxy_lead_access_assigned_leads_open.sql",
  "20261208163744_lead_access_unlicensed_track_no_license_wall.sql",
  "20261208170547_lead_access_restore_license_check.sql",
  "20261208170744_lead_access_unlicensed_track_open_again.sql",
]);
const FIX_VERSION = "20261209175317";
const DEFINES = /create\s+or\s+replace\s+function\s+public\.galaxy_lead_access\s*\(/i;

/** Problems with one migration's text; empty when it keeps the rule or does not define the gate. */
export function problemsIn(name, sql) {
  if (!DEFINES.test(sql) || HISTORICAL.has(name)) return [];
  const problems = [];
  for (const key of ["course_required", "license_required"]) {
    const answers = [...sql.matchAll(new RegExp(`'${key}'\\s*,\\s*([^,)\\n]+)`, "g"))].map(m => m[1].trim());
    if (!answers.length) problems.push(`${name}: defines galaxy_lead_access without answering '${key}' (the open app rejects that answer)`);
    else if (answers.some(a => a !== "false")) problems.push(`${name}: '${key}' is ${answers.find(a => a !== "false")}, so My Leads would wait on it again; it must be the literal false`);
  }
  if (/\bcourse_needed\b/.test(sql)) problems.push(`${name}: carries course_needed, the old training wall`);
  if (name.slice(0, 14) < FIX_VERSION) problems.push(`${name}: an older-versioned file that defines galaxy_lead_access; the deploy would run it over the 2026-12-09 rule`);
  return problems;
}

function selftest() {
  const wall = `create or replace function public.galaxy_lead_access() returns jsonb as $$ begin
    course_needed := not has_sale; return jsonb_build_object('allowed',approved and (assigned or passed=6),
    'license_required',not (owner_exempt or assigned),'course_required',course_needed and not assigned); end $$;`;
  const open = `CREATE OR REPLACE FUNCTION public.galaxy_lead_access() returns jsonb as $$ begin
    return jsonb_build_object('allowed',approved and not paused,'license_required',false,
    'course_complete',passed=6,'course_required',false); end $$;`;
  const cases = [
    ["the old wall under a new version is refused", problemsIn("20261301000000_x.sql", wall).length >= 3],
    ["the old wall under an old, unlisted version is refused (PR #255)", problemsIn("20261207164707_galaxy_lead_access_assigned_leads_open.sql", wall).some(p => /older-versioned/.test(p))],
    ["the current rule passes", problemsIn("20261301000000_x.sql", open).length === 0],
    ["a historical file is left alone", problemsIn("20261207164632_galaxy_lead_access_assigned_leads_open.sql", wall).length === 0],
    ["a file that never defines the gate is left alone", problemsIn("20261301000000_y.sql", "select public.galaxy_lead_access();").length === 0],
    ["dropping a key is refused", problemsIn("20261301000000_x.sql", open.replace(`'course_required',false`, `'x',1`)).some(p => /course_required/.test(p))],
    ["one key turned back on is refused", problemsIn("20261301000000_x.sql", open.replace(`'license_required',false`, `'license_required',not verified`)).length === 1],
  ];
  let failed = 0;
  for (const [what, ok] of cases) { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++; }
  console.log(`check-lead-gate-no-wall --selftest: ${cases.length - failed}/${cases.length} PASS`);
  process.exit(failed ? 1 : 0);
}

if (process.argv.includes("--selftest")) selftest();
else {
  const dir = path.join(path.resolve(import.meta.dirname, ".."), "supabase/migrations");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".sql")).sort() : [];
  const problems = []; let defining = 0;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    if (DEFINES.test(sql)) defining++;
    problems.push(...problemsIn(f, sql));
  }
  if (!files.some(f => f.startsWith(FIX_VERSION))) problems.push(`the 2026-12-09 rule (${FIX_VERSION}_lead_access_no_training_wall.sql) is missing`);
  if (problems.length) {
    console.error("✗ check:lead-gate-no-wall — a migration would put a wall back in front of My Leads:");
    for (const p of problems) console.error("  " + p);
    console.error("  The rule: cleared onto the team and not paused by the owner. Nothing else closes My Leads (Sam, 2026-12-09).");
    process.exit(1);
  }
  console.log(`✓ check:lead-gate-no-wall — ${defining} migrations define the lead gate; none after the 2026-12-09 rule brings a wall back.`);
}
