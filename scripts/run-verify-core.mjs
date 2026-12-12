#!/usr/bin/env node
// MP-456: run every link of the verify:core chain and report EVERY failure.
//
// THE DEFECT THIS REMOVES
// ----------------------
// `verify:core` is a single 80-link `&&` chain. `&&` short-circuits, so the
// run stops at the FIRST red check and the remaining links never execute.
// The log then names one failure, and the operator reads "one thing is wrong"
// when the true answer is unknown — every check after the failure is UNRUN,
// not passing. On 2026-09-06 that masked 26 checks across 6 commits / 7.3h
// (see scripts/check-credential-minting.mjs:189). The sweep afterwards proved
// only 2 were red and both benign, so the incident cost was zero — this is
// shipped as a structural fix, NOT dressed up as a near-miss.
//
// WHY THE EARLIER DEFERRAL WAS WRONG
// ----------------------------------
// MP-454 deferred this, reasoning that "~20 of the checks run AFTER
// `npm run build` and some read dist/, so a naive run-them-all reports
// cascading noise when the build fails." MEASURED, that is false in both
// directions: all 22 post-build links pass with NO dist/ present at all
// (proven in a clean `git clone` of HEAD with dist/ absent, 21/21 then 22/22).
// The one link a grep for "dist" flagged, check:ilike-user-input, matches
// because it EXCLUDES dist/ from its walk. Nothing in the chain consumes the
// build output, so continuing past a red link produces no cascading noise.
//
// The first fixture I built for that measurement was a `git archive` extract,
// which is not a git repository. Six checks failed on `git ls-files`, not on
// dist/, and reading those failures rather than counting them is the only
// reason this file exists. That is MP-403's recorded trap, reproduced.
//
// SINGLE SOURCE OF TRUTH
// ----------------------
// The ordered check list is NOT duplicated here. It is parsed out of
// package.json's `verify:core` at run time, so a check added to that chain is
// picked up automatically and cannot be silently dropped from this runner.
// check:verify-core-nonmasking grades that this file and CI stay honest.
//
// COST, STATED HONESTLY
// ---------------------
// A red run now pays the FULL chain instead of exiting early, because "which
// other checks are also red" is the question this exists to answer. Green runs
// are unchanged. check:tsc-error-count dominates either way.
//
// SHARDS (2026-12-02)
// -------------------
// CI runs this chain in parallel jobs: `--shard <name>` runs one part of it.
// Which links leave the main shard is declared in
// scripts/lib/verify-core-shards.mjs; every link nobody takes stays in the
// remainder shard, so the shards always add up to the whole chain and a check
// added to verify:core cannot fall between them. With no flag this runs the
// whole chain, exactly as before, which is what `npm run verify:core:all`
// does on a laptop.
//
// A shard never reports on the links it did not run: its closing line states
// how many of the chain's links it ran and names the shard(s) holding the
// rest. Each link keeps its position in the FULL chain in the [n/total]
// prefix, so the two CI logs line up with each other and with older logs.
// `--list-shards` prints the split without running anything.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { labelOf, partitionLinks, shardNames } from "./lib/verify-core-shards.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const chain = pkg.scripts?.["verify:core"];

if (typeof chain !== "string" || chain.trim() === "") {
  console.error("✗ run-verify-core — REFUSING TO VOUCH: package.json has no verify:core script.");
  console.error("  This runner derives its list from that chain. With no chain there is no list,");
  console.error("  and exiting 0 here would report a gate that ran ZERO checks as green.");
  process.exit(1);
}

// Refuse to guess. If the chain ever grows a separator this parser does not
// model (`||`, `;`, `&`, subshells), a best-effort split would silently drop
// or merge links and this runner would vouch for checks it never ran.
if (/\|\||;|(?<!&)&(?!&)|\$\(|`/.test(chain)) {
  console.error("✗ run-verify-core — REFUSING TO VOUCH: verify:core contains a separator this parser does not model.");
  console.error("  Chain:", chain);
  process.exit(1);
}

const allLinks = chain.split("&&").map((s) => s.trim()).filter(Boolean);
const BAD = allLinks.filter((l) => !/^npm run (--silent )?[A-Za-z0-9:_-]+$/.test(l));
if (BAD.length) {
  console.error("✗ run-verify-core — REFUSING TO VOUCH: unparseable link(s) in verify:core:");
  for (const b of BAD) console.error("   ", JSON.stringify(b));
  process.exit(1);
}

// ---- which part of the chain is this run responsible for? ----
const argv = process.argv.slice(2);
let shard = null;
let listOnly = false;
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === "--list-shards") listOnly = true;
  else if (arg === "--shard" && typeof argv[i + 1] === "string") shard = argv[(i += 1)];
  else if (arg.startsWith("--shard=")) shard = arg.slice("--shard=".length);
  else {
    // A typo must not quietly become "run something else and call it this".
    console.error(`✗ run-verify-core — REFUSING TO VOUCH: unknown argument ${JSON.stringify(arg)}.`);
    console.error("  Accepted: --shard <name>, --list-shards, or no argument for the whole chain.");
    process.exit(1);
  }
}

const { shards, problems } = partitionLinks(allLinks.map(labelOf));
if (problems.length) {
  console.error("✗ run-verify-core — REFUSING TO VOUCH: the shard split in scripts/lib/verify-core-shards.mjs is not sound:");
  for (const p of problems) console.error("    •", p);
  console.error("  A shard that holds nothing would run zero checks and exit 0.");
  process.exit(1);
}

if (listOnly) {
  console.log(`run-verify-core — ${allLinks.length} link(s) in verify:core, split across ${shards.size} shard(s):\n`);
  for (const [name, held] of shards) {
    console.log(`  ${name}: ${held.length} link(s)${held.length <= 8 ? ` (${held.join(", ")})` : ""}`);
  }
  console.log(`\n  total: ${[...shards.values()].reduce((n, held) => n + held.length, 0)} of ${allLinks.length}`);
  process.exit(0);
}

if (shard !== null && !shards.has(shard)) {
  console.error(`✗ run-verify-core — REFUSING TO VOUCH: there is no shard named ${JSON.stringify(shard)}.`);
  console.error(`  Known shards: ${shardNames().join(", ")}.`);
  process.exit(1);
}

// Selected links, each remembering its position in the full chain.
const mine = shard === null ? null : new Set(shards.get(shard));
const selected = allLinks.map((link, i) => ({ link, position: i + 1 })).filter(({ link }) => mine === null || mine.has(labelOf(link)));
const links = selected.map((s) => s.link);
const total = allLinks.length;
const elsewhere = shard === null ? [] : [...shards.keys()].filter((name) => name !== shard);
const scope = shard === null ? "" : ` [shard ${shard}]`;

if (links.length === 0) {
  console.error(`✗ run-verify-core — REFUSING TO VOUCH: shard ${JSON.stringify(shard)} selected zero links.`);
  process.exit(1);
}

console.log(
  shard === null
    ? `run-verify-core — ${total} link(s), running ALL of them (no short-circuit).\n`
    : `run-verify-core${scope} — running ${links.length} of the chain's ${total} link(s), ALL of this shard (no short-circuit).\n` +
        `  The other ${total - links.length} run in shard(s): ${elsewhere.join(", ")}. This run says nothing about them.\n`,
);

const failures = [];
let cursor = 0;
for (const link of links) {
  const idx = selected[cursor].position;
  cursor += 1;
  const label = labelOf(link);
  const started = Date.now();
  const r = spawnSync(link, { cwd: ROOT, shell: true, stdio: "inherit" });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const code = r.status === null ? 1 : r.status;
  if (code !== 0) {
    failures.push({ label, code, secs });
    console.log(`\n[${idx}/${total}] ✗ ${label} — exit ${code} (${secs}s) — CONTINUING to run the rest\n`);
  } else {
    console.log(`[${idx}/${total}] ✓ ${label} (${secs}s)`);
  }
}

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    shard === null
      ? `✓ verify:core — all ${links.length} link(s) ran and passed. Zero unrun.`
      : `✓ verify:core${scope} — all ${links.length} link(s) of this shard ran and passed. ` +
          `The chain has ${total}; the other ${total - links.length} are graded in shard(s): ${elsewhere.join(", ")}.`,
  );
  process.exit(0);
}
console.log(
  `✗ verify:core${scope} — ${failures.length} of ${links.length} link(s) FAILED. All ${links.length} ran; none were masked.`,
);
for (const f of failures) console.log(`    ✗ ${f.label} (exit ${f.code}, ${f.secs}s)`);
console.log("=".repeat(72));
process.exit(1);
