#!/usr/bin/env node
// wave-tsc-gate-cost (2026-08-11): assert the repo still HAS an authoritative
// type-check, after this wave made the local one fast-but-fallible.
//
// WHY THIS EXISTS
//
//   The root tsconfig.json has `files: []` and only project-references, so
//   `npx tsc --noEmit` exits 0 in ~28s having checked ZERO files. The only
//   real type-check in this repo is check:tsc-error-count's
//   `tsc -b --noEmit --force`.
//
//   Measured 2026-08-11 at b7ecc0b5, that full rebuild costs ~11-12.5 MINUTES
//   while the script's own header advertised "~10-15s" and the CI workflow's
//   advertised "~50s" against a measured 481-640s. A gate priced at 1/50th of
//   its real cost trains the operator to abandon commits mid-flight: MP-274
//   did exactly that, leaving a wave staged-but-uncommitted for an hour while
//   its edge function was already live in prod.
//
//   Dropping --force does not make it cheap either: 845.6s incremental vs
//   881.5s forced, same 229 errors — 4.1% saved. Neither tsconfig sets
//   composite/incremental, so there is no up-to-date check to short-circuit.
//
//   So the check was removed from .husky/pre-commit entirely and
//   .github/workflows/verify-core.yml became the SOLE authority: full --force
//   rebuild on every push to main and every PR, from a cold actions/checkout
//   where no stale cache can exist.
//
//   That leaves exactly one way for this repo to silently stop being
//   type-checked: an edit to the workflow. Narrow verify-core.yml's triggers,
//   drop verify:core from it, mark it continue-on-error, or drop
//   check:tsc-error-count out of the verify:core chain, and there is no
//   type-check anywhere — and NOTHING WOULD GO RED. `npx tsc --noEmit` would
//   keep exiting 0, as it always has, on zero files. That is the precise shape
//   of every fake-success bug in this codebase's history.
//
//   This guard makes that edit loud. It asserts the authority chain end to
//   end, from the workflow trigger down to the --force flag.
//
// THE PARALLEL-JOBS SHAPE (2026-12-02)
//
//   The workflow used to be one job that ran every command itself, so the
//   chain above had one link in the workflow: "is `npm run verify:core` in
//   it". The work now runs in parallel jobs and the required check, "verify",
//   is a final job that only reads their results. The same guarantees are
//   asserted against that shape, plus the ones a single job could not break:
//
//     - the workflow and the final job keep the names branch protection and
//       scripts/galaxy-release.mjs wait for;
//     - the final job runs under `if: always()` (otherwise GitHub skips it
//       when a dependency fails, and a skipped required check passes);
//     - every other job is in its `needs:`, none of them has an `if:` of its
//       own, and its one step is the result check, which accepts nothing but
//       "success" from each of them;
//     - every shard of the verify:core chain is run by one of those jobs, and
//       the final job depends on the one that runs check:tsc-error-count;
//     - no continue-on-error anywhere, no `| tee` without a pipefail shell,
//       one Node version across all jobs.
//
//   The grading lives in scripts/lib/verify-core-workflow.mjs, shared with
//   check:verify-core-nonmasking and with scripts/verify-gate.mjs (the step
//   the final job runs), so the three cannot disagree about what the workflow
//   is. `--selftest` proves each failure mode goes red, against a fixture AND
//   against the real workflow file, and that both go green unmodified.
//
// Reads only the working tree. No network, no DB, no git history.
//
// Usage:
//   node scripts/check-typecheck-authority.mjs              grade the tree
//   node scripts/check-typecheck-authority.mjs --selftest   prove red and green
//   node scripts/check-typecheck-authority.mjs --commands [workflow.yml]
//                                 list every command the workflow executes

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { partitionLinks } from "./lib/verify-core-shards.mjs";
import {
  GATE_COMMAND,
  GATE_ENV_KEY,
  GATE_JOB,
  WORKFLOW_PATH,
  chainLabels,
  gradeNeeds,
  gradeWorkflow,
  listCommands,
  parseWorkflow,
} from "./lib/verify-core-workflow.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(repoRoot, p), "utf8");

if (process.argv.includes("--commands")) {
  const file = process.argv[process.argv.indexOf("--commands") + 1] ?? path.join(repoRoot, WORKFLOW_PATH);
  let job = null;
  for (const row of listCommands(fs.readFileSync(file, "utf8"))) {
    if (row.job !== job) console.log(`\n[${(job = row.job)}]`);
    console.log(`  ${row.command}`);
  }
  process.exit(0);
}

if (process.argv.includes("--selftest")) {
  process.exit(runSelftest().ok ? 0 : 1);
}

const failures = [];
const checks = [];

function assert(ok, label, detail) {
  checks.push({ ok, label });
  if (!ok) failures.push(`${label}\n    ${detail}`);
}

// ---------- Link 1: the workflow still gates, in its parallel-jobs shape ----------
// Triggers, the final job, its needs and result check, shard coverage, and the
// job that runs the type-check. Graded by the shared library; see its header.
const pkg = JSON.parse(read("package.json"));
let wf = "";
let facts = null;
try {
  wf = read(WORKFLOW_PATH);
} catch {
  failures.push(
    "verify-core.yml is MISSING\n    The authoritative type-check workflow no longer exists, and since 2026-08-11 " +
      "pre-commit does not run one either. The repo now has NO type-check at all.",
  );
}

if (wf) {
  const graded = gradeWorkflow({ workflowText: wf, scripts: pkg.scripts ?? {} });
  facts = graded.facts;
  for (const f of graded.failures) assert(false, f.label, f.detail);
  if (graded.failures.length === 0) assert(true, "the workflow gates in its parallel-jobs shape", "");
}

// ---------- Link 2: verify:core still includes the type-check ----------
const verifyCore = pkg.scripts?.["verify:core"] ?? "";

assert(
  verifyCore.includes("check:tsc-error-count"),
  "verify:core no longer includes check:tsc-error-count",
  "CI would run verify:core and never type-check. `npx tsc --noEmit` at the root exits 0 without checking a single file, so nothing else covers this.",
);

assert(
  (pkg.scripts?.["check:tsc-error-count"] ?? "").includes(
    "check-tsc-error-count.mjs",
  ),
  "the check:tsc-error-count npm script is missing or no longer points at the gate",
  "CI resolves the type-check through this script name; verify:core cannot reach it any other way.",
);

// ---------- Link 3: the gate still does a full, authoritative rebuild ----------
const gate = read("scripts/check-tsc-error-count.mjs");

assert(
  /npx tsc -b --noEmit --force/.test(gate),
  "check-tsc-error-count.mjs no longer issues `tsc -b --noEmit --force`",
  "Without --force the graph is judged from .tsbuildinfo, which this file's own 2026-07-27 note records reporting phantom counts in both directions. --force is what makes the CI answer authoritative.",
);

assert(
  /const BASELINE = \d+/.test(gate),
  "check-tsc-error-count.mjs no longer declares a numeric BASELINE",
  "Without a baseline the ratchet cannot fail, and a gate that cannot fail is not a gate.",
);

// ---------- report ----------
if (failures.length) {
  console.error(
    `\n✗ check:typecheck-authority — ${failures.length} broken link(s) in the type-check authority chain\n`,
  );
  failures.forEach((f) => console.error("  • " + f + "\n"));
  console.error(
    "The repo's ONLY real type-check is check:tsc-error-count's `tsc -b --noEmit --force`.",
  );
  console.error(
    "`npx tsc --noEmit` at the root exits 0 without checking any file (tsconfig has `files: []`).",
  );
  console.error(
    "Since 2026-08-11 it does NOT run at commit time — locally it costs 881s (measured),",
  );
  console.error(
    "and a 15-minute hook trained operators to abandon commits mid-gate. CI carrying it",
  );
  console.error("is what makes that trade safe. Restore the chain above.\n");
  process.exit(1);
}

// POSITIVE CONTROL, run every time, before a green is believed.
//
// Everything above is a set of predicates over a parsed file. A predicate that
// has quietly stopped matching (a renamed field, a parser change, an edit to
// the grader that makes one branch unreachable) prints the same confident
// green as a healthy one. So before saying "intact", this run edits the
// workflow into each bad shape it claims to catch and requires red every time.
// It costs under a tenth of a second and it is the same proof `--selftest`
// prints in full. Run only when the tree graded green: a red verdict is already
// the safe answer and its own message is the one the reader needs.
const control = runSelftest({ quiet: true });
if (!control.ok) {
  console.error("\n✗ check:typecheck-authority — THE INSTRUMENT IS BROKEN, so no verdict is offered.\n");
  console.error(`  The tree graded green, but ${control.failed} of ${control.passed + control.failed} self-test assertion(s) failed:`);
  for (const line of control.broken) console.error(`    ✗ ${line}`);
  console.error("\n  A green from a guard that cannot see red means nothing. See every case with:");
  console.error("    node scripts/check-typecheck-authority.mjs --selftest\n");
  process.exit(1);
}

const shardText = facts
  ? Object.entries(facts.shardJobs).map(([shard, jobs]) => `${shard} (${facts.shardSizes[shard]} links) in job ${jobs.join("+")}`).join(", ")
  : "";
console.log(
  `✓ check:typecheck-authority — ${checks.length}/${checks.length} links intact ` +
    `(verify-core.yml on push+PR → ${facts.jobs.length - 1} parallel jobs → final job "${GATE_JOB}" needs all of them, ` +
    `if: always(), accepts only "success" → job ${facts.typecheckJobs.join("+")} runs check:tsc-error-count → tsc -b --force). ` +
    `verify:core shards: ${shardText}. ` +
    `Positive control: ${control.passed} bad-shape and good-shape assertions held.`,
);
process.exit(0);

// ---------------------------------------------------------------------------
// --selftest
//
// A guard is worth what it has been seen to refuse. Each case below edits a
// workflow into one specific bad shape and requires the grader to fail it FOR
// THAT REASON (the expected label must appear, so a case cannot pass by being
// red about something else). Every edit is located through the parser's own
// line spans, not by matching text, and every case first proves the edit
// LANDED: a mutation that changes nothing "passes" any assertion about the
// result, which is the trap this repo's proof harnesses have fallen into more
// than once.
//
// The cases run against two bases: a small fixture kept here (so the proof
// does not depend on the real file's wording) and the real verify-core.yml
// (so the proof is about the file that actually gates). Both must grade
// green before any mutation is believed.
// ---------------------------------------------------------------------------
function runSelftest({ quiet = false } = {}) {
  const pkg = JSON.parse(read("package.json"));
  const scripts = pkg.scripts ?? {};
  const broken = [];
  const say = (line) => {
    if (!quiet) console.log(line);
  };
  const setup = [
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    '          node-version: "20"',
    "      - name: Install deps",
    "        run: npm ci --no-audit --no-fund",
  ];
  const fixture = [
    "name: Verify core checks",
    "on:",
    "  push:",
    "    branches: [main]",
    "  pull_request:",
    "    branches: [main]",
    "jobs:",
    "  unit-tests:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...setup,
    "      - name: Unit tests",
    "        shell: bash",
    "        run: npm test 2>&1 | tee vitest.log",
    "  guards:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...setup,
    "      - name: Guards",
    "        shell: bash",
    "        run: npm run verify:core:all -- --shard guards 2>&1 | tee verify-core.log",
    "  edge-types:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...setup,
    "      - name: Edge types",
    "        shell: bash",
    "        run: npm run verify:core:all -- --shard edge-types 2>&1 | tee verify-core.log",
    "  verify:",
    "    if: always()",
    "    needs: [unit-tests, guards, edge-types]",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    '          node-version: "20"',
    "      - name: Require every job above to have succeeded",
    "        env:",
    "          NEEDS_JSON: ${{ toJSON(needs) }}",
    "        run: node scripts/verify-gate.mjs",
    "",
  ].join("\n");

  // ---- span-based edits ----
  const jobOf = (text, id) => {
    const job = parseWorkflow(text).jobs.find((j) => j.id === id);
    if (!job) throw new Error(`selftest: no job "${id}" to mutate`);
    return job;
  };
  const splice = (text, start, end, replacement) => {
    const lines = text.split("\n");
    lines.splice(start, end - start, ...replacement);
    return lines.join("\n");
  };
  const gateStepOf = (text) => {
    const step = jobOf(text, GATE_JOB).steps.find((s) => (s.run ?? "").includes("scripts/verify-gate.mjs"));
    if (!step) throw new Error("selftest: the gate step was not found");
    return step;
  };
  const shardStepOf = (text, id) => {
    const step = jobOf(text, id).steps.find((s) => /npm run verify:core:all/.test(s.run ?? ""));
    if (!step) throw new Error(`selftest: job "${id}" has no verify:core step`);
    return step;
  };
  const lineIn = (text, step, pattern) => {
    const lines = text.split("\n");
    for (let i = step.start; i < step.end; i += 1) if (pattern.test(lines[i])) return i;
    throw new Error(`selftest: no line matching ${pattern} in the step at line ${step.start + 1}`);
  };
  const setNeeds = (text, keep) => {
    const job = jobOf(text, GATE_JOB);
    return splice(text, job.needsSpan[0], job.needsSpan[1], [`    needs: [${keep.join(", ")}]`]);
  };
  const dropFromNeeds = (id) => (text) => setNeeds(text, jobOf(text, GATE_JOB).needs.filter((n) => n !== id));
  const setGateIf = (value) => (text) => {
    const job = jobOf(text, GATE_JOB);
    return splice(text, job.ifSpan[0], job.ifSpan[1], value === null ? [] : [`    if: ${value}`]);
  };
  const replaceLine = (text, index, fn) => {
    const lines = text.split("\n");
    return splice(text, index, index + 1, [].concat(fn(lines[index])));
  };
  const addJobKey = (id, line) => (text) => splice(text, jobOf(text, id).start + 1, jobOf(text, id).start + 1, [line]);
  const addStepKey = (pickStep, line) => (text) => {
    const step = pickStep(text);
    const index = lineIn(text, step, /^\s+run:/);
    return splice(text, index, index, [line]);
  };

  // The three inline forms people reach for instead of the gate script. Each
  // one is green when a dependency was skipped.
  const inlineGate = (expression) => (text) => {
    const step = gateStepOf(text);
    return splice(text, step.start, step.end, [
      "      - name: Require every job above to have succeeded",
      `        if: \${{ ${expression} }}`,
      "        run: exit 1",
    ]);
  };

  const others = (text) => parseWorkflow(text).jobs.map((j) => j.id).filter((id) => id !== GATE_JOB);

  // name, edit, label the grader must report
  const cases = (text) => [
    ...others(text).map((id) => [
      `parallel job "${id}" removed from the final job's needs`,
      dropFromNeeds(id),
      `parallel job "${id}" is not in the final verify job's needs:`,
    ]),
    ["final job loses `if: always()`", setGateIf(null), "the final verify job has no `if: always()`"],
    ["final job runs under success() instead", setGateIf("success()"), "not always()"],
    ["final job runs under !cancelled() instead", setGateIf("${{ !cancelled() }}"), "not always()"],
    [
      "`if: always()` kept, result check deleted",
      (text) => {
        const step = gateStepOf(text);
        return splice(text, step.start, step.end, ["      - name: Done", "        run: echo all jobs finished"]);
      },
      "no longer checks its dependencies' results",
    ],
    [
      "result check replaced by `contains(needs.*.result, 'failure')` (a skipped dependency passes)",
      inlineGate("contains(needs.*.result, 'failure')"),
      "no longer checks its dependencies' results",
    ],
    [
      "result check replaced by failure-or-cancelled (a skipped dependency still passes)",
      inlineGate("contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')"),
      "no longer checks its dependencies' results",
    ],
    [
      "result check made conditional",
      addStepKey(gateStepOf, "        if: failure()"),
      "the result-check step is conditional",
    ],
    [
      "result check followed by `|| true`",
      (text) => replaceLine(text, lineIn(text, gateStepOf(text), /^\s+run:/), (l) => `${l} || true`),
      "does not run the gate script on its own",
    ],
    [
      "result check given one job's result instead of all of them",
      (text) => replaceLine(text, lineIn(text, gateStepOf(text), /NEEDS_JSON:/), (l) => l.replace(/NEEDS_JSON:.*/, "NEEDS_JSON: ${{ toJSON(needs.guards) }}")),
      "is not given every dependency's result",
    ],
    [
      "a parallel job allowed to be skipped (its own if:)",
      addJobKey("edge-types", "    if: github.event_name == 'push'"),
      `parallel job "edge-types" has its own if:`,
    ],
    [
      "the type-check job allowed to be skipped (its own if:)",
      addJobKey("guards", "    if: ${{ github.actor != 'dependabot[bot]' }}"),
      `parallel job "guards" has its own if:`,
    ],
    [
      "a shard's job deleted outright (and dropped from needs so the file stays valid)",
      (text) => {
        const job = jobOf(text, "edge-types");
        return dropFromNeeds("edge-types")(splice(text, job.start, job.end, []));
      },
      `shard "edge-types" of verify:core is run by no job`,
    ],
    [
      "the type-check's shard run by no job",
      (text) => {
        const step = shardStepOf(text, "guards");
        return splice(text, step.start, step.end, ["      - name: Guards", "        run: echo skipped for speed"]);
      },
      "no job runs the shard that holds check:tsc-error-count",
    ],
    [
      "a shard step made conditional",
      addStepKey((text) => shardStepOf(text, "guards"), "        if: github.event_name == 'push'"),
      "runs verify:core behind a condition",
    ],
    [
      "a shard step followed by `|| true`",
      (text) => replaceLine(text, lineIn(text, shardStepOf(text, "guards"), /^\s+run:/), (l) => `${l} || true`),
      "runs verify:core in a form this guard does not accept",
    ],
    [
      "a shard step pointed at a shard that does not exist",
      (text) => replaceLine(text, lineIn(text, shardStepOf(text, "edge-types"), /^\s+run:/), (l) => l.replace("--shard edge-types", "--shard edge-type")),
      `asks for shard "edge-type", which does not exist`,
    ],
    [
      "`| tee` step loses `shell: bash` (no pipefail, the step cannot fail)",
      (text) => {
        const index = lineIn(text, shardStepOf(text, "guards"), /^\s+shell:\s*bash/);
        return splice(text, index, index + 1, []);
      },
      "pipes into tee without `shell: bash`",
    ],
    [
      "continue-on-error on a step",
      addStepKey((text) => shardStepOf(text, "guards"), "        continue-on-error: true"),
      "sets continue-on-error",
    ],
    ["continue-on-error on a job", addJobKey("unit-tests", "    continue-on-error: true"), "sets continue-on-error"],
    [
      "continue-on-error as an expression",
      addJobKey("unit-tests", "    continue-on-error: ${{ github.event_name == 'pull_request' }}"),
      "sets continue-on-error",
    ],
    [
      "push trigger removed",
      (text) => {
        const lines = text.split("\n");
        const index = lines.findIndex((l) => /^ {2}push:\s*$/.test(l));
        if (index === -1) throw new Error("selftest: no push trigger to remove");
        return splice(text, index, index + 2, []);
      },
      "no longer runs on push to main",
    ],
    [
      "pull_request trigger removed",
      (text) => {
        const lines = text.split("\n");
        const index = lines.findIndex((l) => /^ {2}pull_request:\s*$/.test(l));
        if (index === -1) throw new Error("selftest: no pull_request trigger to remove");
        return splice(text, index, index + 2, []);
      },
      "no longer runs on pull_request",
    ],
    [
      "workflow renamed",
      (text) => text.replace(/^name: Verify core checks$/m, "name: CI"),
      `the workflow is no longer named "Verify core checks"`,
    ],
    ["final job given a different display name", addJobKey(GATE_JOB, "    name: gate"), `not "${GATE_JOB}"`],
    [
      "a second job reporting under the required name",
      addJobKey("unit-tests", "    name: verify"),
      `also reports under the name "${GATE_JOB}"`,
    ],
    [
      "one job on a different Node version",
      (text) => {
        const step = jobOf(text, "edge-types").steps.find((s) => /setup-node/.test(s.uses ?? ""));
        return replaceLine(text, lineIn(text, step, /node-version:/), (l) => l.replace(/node-version:.*/, 'node-version: "22"'));
      },
      "do not all pin one Node version",
    ],
    [
      "a shape the parser cannot read (tab indentation)",
      (text) => replaceLine(text, jobOf(text, GATE_JOB).start + 1, (l) => `\t${l.trimStart()}`),
      "REFUSES TO VOUCH",
    ],
  ];

  let passed = 0;
  let failed = 0;
  const ok = (line) => {
    passed += 1;
    say(`  ✓ ${line}`);
  };
  const bad = (line) => {
    failed += 1;
    broken.push(line);
    say(`  ✗ ${line}`);
  };

  say("check:typecheck-authority --selftest\n");

  for (const [baseName, base] of [["fixture", fixture], ["real verify-core.yml", read(WORKFLOW_PATH)]]) {
    say(`[${baseName}]`);
    const clean = gradeWorkflow({ workflowText: base, scripts });
    if (clean.failures.length) {
      bad(`green: unmodified ${baseName} should pass and does not: ${clean.failures.map((f) => f.label).join("; ")}`);
      continue;
    }
    ok(`green: unmodified ${baseName} passes (${clean.facts.jobs.length - 1} parallel jobs, ${Object.keys(clean.facts.shardJobs).length} shards)`);
    for (const [name, edit, expected] of cases(base)) {
      let mutated;
      try {
        mutated = edit(base);
      } catch (error) {
        bad(`${name}: the edit could not be applied (${error.message})`);
        continue;
      }
      if (mutated === base) {
        bad(`${name}: THE MUTATION DID NOT LAND. Nothing was edited, so nothing was proven.`);
        continue;
      }
      const labels = gradeWorkflow({ workflowText: mutated, scripts }).failures.map((f) => f.label);
      if (labels.length === 0) bad(`${name}: graded GREEN. The guard does not catch this.`);
      else if (!labels.some((l) => l.includes(expected))) bad(`${name}: red, but not for the expected reason. Wanted "${expected}", got: ${labels.join("; ")}`);
      else ok(`red:   ${name}`);
    }
    say("");
  }

  // ---- the runtime gate: what the final job's step accepts ----
  say("[verify-gate: results the final job accepts]");
  const names = others(fixture);
  const results = (overrides = {}) => JSON.stringify(Object.fromEntries(names.map((n) => [n, { result: overrides[n] ?? "success", outputs: {} }])));
  const without = (id) => JSON.stringify(Object.fromEntries(names.filter((n) => n !== id).map((n) => [n, { result: "success" }])));
  const gateCases = [
    ["every job success", results(), true],
    ["one job failure", results({ guards: "failure" }), false],
    ["one job cancelled", results({ "edge-types": "cancelled" }), false],
    ["one job skipped", results({ "unit-tests": "skipped" }), false],
    ["every job skipped", results(Object.fromEntries(names.map((n) => [n, "skipped"]))), false],
    ["a job the workflow defines is missing from needs", without("guards"), false],
    ["a job with no result field", JSON.stringify(Object.fromEntries(names.map((n) => [n, {}]))), false],
    ["a result GitHub does not document (neutral)", results({ guards: "neutral" }), false],
    ["empty needs object", "{}", false],
    ["needs is null", "null", false],
    ["needs is an array", "[]", false],
    [`${GATE_ENV_KEY} empty`, "", false],
    [`${GATE_ENV_KEY} unset`, undefined, false],
    [`${GATE_ENV_KEY} not JSON`, "success", false],
  ];
  for (const [name, needsJson, want] of gateCases) {
    const got = gradeNeeds({ needsJson, workflowText: fixture }).ok;
    if (got === want) ok(`${want ? "green:" : "red:  "} ${name}`);
    else bad(`${name}: expected ${want ? "pass" : "fail"}, got ${got ? "pass" : "fail"}`);
  }
  const unreadable = gradeNeeds({ needsJson: results(), workflowText: "jobs: {}\n" }).ok;
  if (unreadable === false) ok("red:   workflow file unreadable, even with every result success");
  else bad("workflow file unreadable: expected fail, got pass");
  const realGate = gradeNeeds({
    needsJson: JSON.stringify(Object.fromEntries(others(read(WORKFLOW_PATH)).map((n) => [n, { result: "success" }]))),
    workflowText: read(WORKFLOW_PATH),
  });
  if (realGate.ok) ok(`green: real verify-core.yml, all ${realGate.rows.length} of its jobs success`);
  else bad(`real verify-core.yml with every job success should pass: ${realGate.reason}`);
  say("");

  // ---- the shards: nothing falls between them ----
  say("[shards: the parts of verify:core add up to the whole]");
  const labels = chainLabels(scripts) ?? [];
  const real = partitionLinks(labels);
  const flat = [...real.shards.values()].flat();
  const sameMultiset = JSON.stringify([...flat].sort()) === JSON.stringify([...labels].sort());
  if (labels.length > 0 && real.problems.length === 0 && sameMultiset) {
    ok(`green: ${labels.length} links -> ${[...real.shards].map(([k, v]) => `${k} ${v.length}`).join(" + ")}, each link in exactly one shard`);
  } else {
    bad(`the real chain does not partition cleanly: ${real.problems.join("; ") || "link sets differ"}`);
  }
  const added = partitionLinks([...labels, "check:added-tomorrow"]);
  if (added.shards.get("guards")?.includes("check:added-tomorrow") && added.problems.length === 0) ok("green: a link added to the chain lands in the remainder shard without any edit");
  else bad("a newly added link did not land in the remainder shard");
  const shardCases = [
    ["a shard takes a link that is not in the chain (renamed or removed)", partitionLinks(labels.filter((l) => l !== "check:deno-typecheck"))],
    ["one link taken by two shards", partitionLinks(labels, { a: ["check:deno-typecheck"], b: ["check:deno-typecheck"] })],
    ["a shard that takes nothing", partitionLinks(labels, { a: [] })],
    ["every link taken, remainder empty", partitionLinks(["build"], { a: ["build"] })],
  ];
  for (const [name, result] of shardCases) {
    if (result.problems.length) ok(`red:   ${name}`);
    else bad(`${name}: the partition reported no problem`);
  }

  say("");
  if (failed) {
    say(`✗ check:typecheck-authority --selftest — ${failed} of ${passed + failed} assertion(s) FAILED.`);
    return { ok: false, passed, failed, broken };
  }
  say(`✓ check:typecheck-authority --selftest — all ${passed} assertion(s) held: every bad shape graded red for its own reason, every good one green.`);
  say(`  (gate command graded: \`${GATE_COMMAND}\`)`);
  return { ok: true, passed, failed, broken };
}
