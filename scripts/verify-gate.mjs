#!/usr/bin/env node
// verify-gate: the last step of the required CI check (2026-12-02).
//
// The job named "verify" in .github/workflows/verify-core.yml is the one
// status branch protection and scripts/galaxy-release.mjs wait for. Since the
// work moved into parallel jobs, that job runs nothing but this script. It
// reads the result of every job it depends on and exits 0 only when each one
// is exactly "success".
//
// WHAT COUNTS AS A PASS, AND WHY NOTHING ELSE DOES
//
//   success    -> pass.
//   failure    -> fail. A check went red.
//   cancelled  -> fail. The job stopped before its checks finished.
//   skipped    -> fail. The job ran none of its checks. This is the case the
//                 common inline form (`!contains(needs.*.result, 'failure')`)
//                 lets through.
//   not listed -> fail. The workflow defines a job this step was never told
//                 about, which means it was dropped from `needs:`. Its result
//                 is unknown, and unknown is never green.
//
//   The list of jobs that must pass is read from the workflow file in this
//   checkout, not only from the `needs` context. If someone removes a job
//   from `needs:`, GitHub stops reporting it, so a script that looked only at
//   `needs` would see nothing wrong. check:typecheck-authority catches that
//   edit before it is committed; this catches it again at run time.
//
// The grading lives in scripts/lib/verify-core-workflow.mjs (gradeNeeds) and
// is proven in both directions by `npm run check:typecheck-authority-selftest`.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GATE_ENV_KEY, GATE_JOB, WORKFLOW_PATH, gradeNeeds } from "./lib/verify-core-workflow.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let workflowText = "";
try {
  workflowText = readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
} catch (error) {
  console.log(`::error title=${GATE_JOB}::could not read ${WORKFLOW_PATH} (${error.message}). Refusing to report a pass.`);
  process.exit(1);
}

const verdict = gradeNeeds({ needsJson: process.env[GATE_ENV_KEY], workflowText });

if (verdict.rows.length) {
  console.log(`${GATE_JOB}: results of the jobs this check depends on\n`);
  for (const row of verdict.rows) console.log(`  ${row.ok ? "✓" : "✗"} ${row.job}: ${row.result}`);
  console.log("");
}

if (verdict.ok) {
  console.log(`✓ ${GATE_JOB}: all ${verdict.rows.length} job(s) succeeded. Nothing was skipped, cancelled or left out.`);
  process.exit(0);
}

console.log(`✗ ${GATE_JOB}: ${verdict.reason}`);
if (verdict.rows.some((row) => row.result === "failure")) {
  console.log("  Open the job marked ✗ above for the check that failed. This job only reads results.");
}
console.log(`::error title=${GATE_JOB}::${verdict.reason}`);
process.exit(1);
