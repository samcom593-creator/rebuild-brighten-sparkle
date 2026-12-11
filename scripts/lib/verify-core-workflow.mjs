// Reads the shape of .github/workflows/verify-core.yml and grades it
// (2026-12-02, the parallel-jobs split).
//
// WHAT IS BEING PROTECTED
//
//   Branch protection on main requires one status context, "verify".
//   scripts/galaxy-release.mjs requires a successful check named "verify" from
//   the workflow named "Verify core checks". Until 2026-12-02 that one job ran
//   every command itself, so "verify is green" and "every check ran green"
//   were the same fact.
//
//   The work now runs in parallel jobs and "verify" is a final job that only
//   reads their results. That is faster, and it opens failure modes a single
//   job could not have. Every one of them ends the same way: "verify" turns
//   green while some check did not run, or ran red.
//
//     - a parallel job is dropped from the final job's `needs:`, so its result
//       is never read;
//     - the final job has no `if: always()`. GitHub then SKIPS it when a
//       dependency fails, and a skipped required check counts as passing;
//     - the final job has `if: always()` but no longer checks results, so it
//       is green whatever happened upstream;
//     - the result check tolerates "skipped" or "cancelled" (the common
//       `!contains(needs.*.result, 'failure')` form does exactly that);
//     - a parallel job gets its own `if:` and is skipped on some events;
//     - a shard of the verify:core chain is run by no job at all;
//     - a step is copied between jobs and loses `shell: bash`, so `| tee`
//       reports tee's exit status and the step can no longer fail.
//
//   gradeWorkflow() names each of these. check:typecheck-authority and
//   check:verify-core-nonmasking both call it, so there is one derivation of
//   "does CI still run everything", not two that can drift apart.
//
// A PARSER THAT REFUSES
//
//   The repo has no YAML dependency of its own, so this reads the subset of
//   YAML the workflow actually uses, line by line. Anything outside that
//   subset (tabs, a flow mapping where a job should be, a `needs:` list
//   wrapped across lines) throws WorkflowRefusal, and every caller turns a
//   refusal into a failure. It never guesses: a best-effort parse that
//   dropped a job would vouch for a job nobody graded.

import { NAMED_SHARDS, REST_SHARD, labelOf, partitionLinks } from "./verify-core-shards.mjs";

export const WORKFLOW_PATH = ".github/workflows/verify-core.yml";
export const WORKFLOW_NAME = "Verify core checks";
export const GATE_JOB = "verify";
export const GATE_SCRIPT = "scripts/verify-gate.mjs";
export const GATE_COMMAND = `node ${GATE_SCRIPT}`;
export const GATE_ENV_KEY = "NEEDS_JSON";
export const GATE_ENV_VALUE = "${{ toJSON(needs) }}";
export const RUNNER = "scripts/run-verify-core.mjs";
export const TYPECHECK_LINK = "check:tsc-error-count";

export class WorkflowRefusal extends Error {}

const refuse = (message) => {
  throw new WorkflowRefusal(message);
};

// A YAML comment starts at a `#` that begins the line or follows whitespace,
// outside quotes. Inside a `run: |` block the same rule drops shell comments,
// which is what a grader wants: a command mentioned in a comment is not run.
function dropYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, "");
  }
  return line;
}

const indentOf = (line) => line.length - line.trimStart().length;
const unquote = (s) => {
  const t = String(s).trim();
  const m = /^"(.*)"$/.exec(t) || /^'(.*)'$/.exec(t);
  return m ? m[1] : t;
};
const BLOCK_SCALAR = /^[|>][+-]?$/;
const KEY_LINE = /^\s*([A-Za-z_][\w.-]*):(?:\s+(.*))?$/;

// Entries of a block mapping whose keys sit at exactly `indent`. Deeper lines
// belong to the entry above them.
function readMapping(lines, start, end, indent, where) {
  const entries = [];
  for (let i = start; i < end; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    if (ind > indent) {
      if (!entries.length) refuse(`line ${i + 1} (${where}): content is indented deeper than any key above it.`);
      continue;
    }
    if (ind < indent) refuse(`line ${i + 1} (${where}): indentation drops below the block it sits in.`);
    const m = KEY_LINE.exec(line);
    if (!m) refuse(`line ${i + 1} (${where}): expected "key: value", found: ${line.trim()}`);
    if (entries.length) entries[entries.length - 1].end = i;
    entries.push({ key: m[1], inline: (m[2] ?? "").trim(), start: i, end });
  }
  return entries;
}

function scalarOf(lines, entry) {
  if (!entry) return null;
  if (entry.inline && !BLOCK_SCALAR.test(entry.inline)) return unquote(entry.inline);
  const body = lines.slice(entry.start + 1, entry.end);
  while (body.length && !body[body.length - 1].trim()) body.pop();
  if (!body.length) return entry.inline ? "" : null;
  if (!entry.inline) return null; // a nested mapping or list, not a scalar
  const margin = Math.min(...body.filter((l) => l.trim()).map(indentOf));
  const dedented = body.map((l) => l.slice(margin));
  return entry.inline.startsWith(">") ? dedented.map((l) => l.trim()).filter(Boolean).join(" ") : dedented.join("\n");
}

function listOf(lines, entry, where) {
  if (!entry) return [];
  if (entry.inline) {
    const flow = /^\[(.*)\]$/.exec(entry.inline);
    if (flow) return flow[1].split(",").map(unquote).filter(Boolean);
    if (/^["']?[\w-]+["']?$/.test(entry.inline)) return [unquote(entry.inline)];
    refuse(`line ${entry.start + 1} (${where}): a list this guard cannot read: ${entry.inline}`);
  }
  const items = [];
  for (let i = entry.start + 1; i < entry.end; i += 1) {
    if (!lines[i].trim()) continue;
    const m = /^\s*-\s+(\S.*)$/.exec(lines[i]);
    if (!m) refuse(`line ${i + 1} (${where}): expected a "- item" list entry, found: ${lines[i].trim()}`);
    items.push(unquote(m[1]));
  }
  return items;
}

function mapOf(lines, entry, where) {
  if (!entry) return {};
  if (entry.inline) refuse(`line ${entry.start + 1} (${where}): an inline mapping this guard cannot read: ${entry.inline}`);
  const body = lines.slice(entry.start + 1, entry.end).filter((l) => l.trim());
  if (!body.length) return {};
  const out = {};
  for (const e of readMapping(lines, entry.start + 1, entry.end, indentOf(body[0]), where)) out[e.key] = scalarOf(lines, e) ?? "";
  return out;
}

// `${{ always() }}` and `always()` are the same condition.
export const normalizeIf = (value) =>
  value === null || value === undefined
    ? null
    : String(value).trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1").replace(/\s+/g, " ");

const normalizeExpr = (value) => String(value ?? "").replace(/\s+/g, "");

/** Command lines of a `run:` body: one per shell line, continuations joined. */
export function commandLines(run) {
  if (!run) return [];
  return run
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export function parseWorkflow(text) {
  if (typeof text !== "string" || !text.trim()) refuse("the workflow file is empty or was not read.");
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((raw, i) => {
    if (/^\s*\t/.test(raw)) refuse(`line ${i + 1} is indented with a tab; this guard reads space indentation only.`);
    return dropYamlComment(raw);
  });

  const top = [];
  lines.forEach((line, i) => {
    if (!line.trim() || indentOf(line) !== 0) return;
    const m = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_][\w-]*)):(?:\s+(.*))?$/.exec(line);
    if (!m) refuse(`line ${i + 1}: a top-level entry this guard cannot read: ${line.trim()}`);
    if (top.length) top[top.length - 1].end = i;
    top.push({ key: m[1] ?? m[2] ?? m[3], inline: (m[4] ?? "").trim(), start: i, end: lines.length });
  });
  const section = (key) => top.find((t) => t.key === key) ?? null;

  const jobsSection = section("jobs");
  if (!jobsSection) refuse("there is no top-level `jobs:` block.");
  const onSection = section("on");
  if (!onSection) refuse("there is no top-level `on:` block.");

  const jobs = [];
  for (let i = jobsSection.start + 1; i < jobsSection.end; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    if (ind < 2) refuse(`line ${i + 1}: content under jobs: is not indented.`);
    if (ind > 2) {
      if (!jobs.length) refuse(`line ${i + 1}: content under jobs: before any job id.`);
      continue;
    }
    const m = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
    if (!m) refuse(`line ${i + 1}: a job entry this guard cannot read: ${line.trim()}`);
    if (jobs.some((j) => j.id === m[1])) refuse(`line ${i + 1}: job id "${m[1]}" is declared twice.`);
    if (jobs.length) jobs[jobs.length - 1].end = i;
    jobs.push({ id: m[1], start: i, end: jobsSection.end });
  }
  if (!jobs.length) refuse("the `jobs:` block declares no jobs.");

  for (const job of jobs) {
    const where = `job ${job.id}`;
    const entries = readMapping(lines, job.start + 1, job.end, 4, where);
    const entry = (key) => entries.find((e) => e.key === key) ?? null;
    job.entries = entries;
    job.name = scalarOf(lines, entry("name"));
    job.if = normalizeIf(scalarOf(lines, entry("if")));
    job.ifSpan = entry("if") ? [entry("if").start, entry("if").end] : null;
    job.needs = listOf(lines, entry("needs"), `${where} needs`);
    job.needsSpan = entry("needs") ? [entry("needs").start, entry("needs").end] : null;
    job.uses = scalarOf(lines, entry("uses"));
    job.steps = [];

    const stepsEntry = entry("steps");
    if (!stepsEntry) {
      if (!job.uses) refuse(`${where} has neither steps: nor uses:.`);
      continue;
    }
    if (stepsEntry.inline) refuse(`line ${stepsEntry.start + 1} (${where}): inline steps this guard cannot read.`);
    let dash = null;
    const spans = [];
    for (let i = stepsEntry.start + 1; i < stepsEntry.end; i += 1) {
      const line = lines[i];
      if (!line.trim()) continue;
      const ind = indentOf(line);
      if (dash === null) {
        if (!/^\s*- \S/.test(line)) refuse(`line ${i + 1} (${where}): expected the first step to start with "- ".`);
        dash = ind;
      }
      if (ind < dash) refuse(`line ${i + 1} (${where}): indentation drops below the steps list.`);
      if (ind === dash) {
        if (!/^\s*- \S/.test(line)) refuse(`line ${i + 1} (${where}): expected a step to start with "- ", found: ${line.trim()}`);
        if (spans.length) spans[spans.length - 1].end = i;
        spans.push({ start: i, end: stepsEntry.end });
      }
    }
    if (!spans.length) refuse(`${where} has an empty steps: list.`);

    for (const span of spans) {
      const local = lines.slice();
      local[span.start] = local[span.start].replace(/^(\s*)- /, "$1  ");
      const sw = `${where}, step at line ${span.start + 1}`;
      const fields = readMapping(local, span.start, span.end, dash + 2, sw);
      const field = (key) => fields.find((f) => f.key === key) ?? null;
      job.steps.push({
        start: span.start,
        end: span.end,
        name: scalarOf(local, field("name")),
        uses: scalarOf(local, field("uses")),
        run: scalarOf(local, field("run")),
        shell: scalarOf(local, field("shell")),
        if: normalizeIf(scalarOf(local, field("if"))),
        env: mapOf(local, field("env"), `${sw} env`),
        with: mapOf(local, field("with"), `${sw} with`),
      });
    }
  }

  return {
    name: unquote(section("name")?.inline ?? ""),
    onText: lines.slice(onSection.start, onSection.end).join("\n"),
    code: lines.join("\n"),
    jobs,
  };
}

/** Name of the npm script that invokes the non-masking runner, or null. */
export function runnerEntryName(scripts) {
  const hit = Object.entries(scripts ?? {}).find(([, cmd]) => String(cmd).includes(RUNNER));
  return hit ? hit[0] : null;
}

/** Ordered link labels of verify:core, or null when there is no chain. */
export function chainLabels(scripts) {
  const chain = scripts?.["verify:core"];
  if (typeof chain !== "string" || !chain.trim()) return null;
  return chain.split("&&").map((s) => s.trim()).filter(Boolean).map(labelOf);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Grade the workflow's shape. Returns { failures: [{label, detail}], facts }.
 * An empty `failures` means: the job named "verify" can only be green when
 * every job in the workflow succeeded, and those jobs between them run every
 * link of verify:core.
 */
export function gradeWorkflow({ workflowText, scripts, named = NAMED_SHARDS, rest = REST_SHARD }) {
  const failures = [];
  // `topic` says whose question a failure answers, so a guard can report only
  // its own: "shards" = does CI run every link of the chain; "refusal" = the
  // file could not be read at all (everybody's problem).
  let topic = "refusal";
  const fail = (label, detail) => failures.push({ topic, label, detail });

  let wf;
  try {
    wf = parseWorkflow(workflowText);
  } catch (error) {
    if (!(error instanceof WorkflowRefusal)) throw error;
    fail(
      "verify-core.yml has a shape this guard cannot read, so it REFUSES TO VOUCH",
      `${error.message} This is not a verdict on the workflow: the guard could not establish what it runs. ` +
        "Write the workflow in the plain block style the rest of the file uses.",
    );
    return { failures, facts: null };
  }

  // ---- the names branch protection and the release script key on ----
  topic = "names";
  if (wf.name !== WORKFLOW_NAME) {
    fail(
      `the workflow is no longer named "${WORKFLOW_NAME}"`,
      `Found name: ${JSON.stringify(wf.name)}. scripts/galaxy-release.mjs accepts a release only on a successful ` +
        `"verify" check from the workflow with exactly that name, so every release would be refused.`,
    );
  }

  // ---- triggers ----
  topic = "triggers";
  if (!(/\bpush:/.test(wf.onText) && /branches:\s*\[[^\]]*\bmain\b/.test(wf.onText))) {
    fail(
      "verify-core.yml no longer runs on push to main",
      "This is the only place the type-check runs. Nothing checks types at commit time any more.",
    );
  }
  if (!/\bpull_request:/.test(wf.onText)) {
    fail("verify-core.yml no longer runs on pull_request", "PRs would merge without an authoritative type-check.");
  }

  // ---- nothing on the gating path may be unable to fail ----
  topic = "cannot-fail";
  // `continue-on-error: true` made GitHub record a FAILED step as "success" for
  // 8 days (2026-08-07). An expression is refused too: it can evaluate to true.
  if (/continue-on-error:\s*(?!false\s*$)\S/m.test(wf.code)) {
    fail(
      "verify-core.yml sets continue-on-error",
      "A step or job that cannot fail cannot gate anything. GitHub reports its conclusion as success. " +
        "This repo lost 8 days of deploys to that flag. Only a literal `false` is accepted.",
    );
  }

  // ---- the final job ----
  topic = "gate";
  const gate = wf.jobs.find((j) => j.id === GATE_JOB) ?? null;
  const others = wf.jobs.filter((j) => j.id !== GATE_JOB);
  if (!gate) {
    fail(
      `there is no job with the id "${GATE_JOB}"`,
      `Branch protection on main requires the status context "${GATE_JOB}" and the release script requires a check ` +
        "with that name. Without the job, nothing can merge, or the requirement gets removed and nothing gates.",
    );
  }
  if (gate && gate.name !== null && gate.name !== GATE_JOB) {
    fail(
      `the final job reports under the name ${JSON.stringify(gate.name)}, not "${GATE_JOB}"`,
      `The check context is the job's name. Branch protection would wait forever for "${GATE_JOB}".`,
    );
  }
  for (const job of others) {
    if (job.name === GATE_JOB) {
      fail(
        `job "${job.id}" also reports under the name "${GATE_JOB}"`,
        "Two checks with the required name: a green one can satisfy branch protection while the real gate is red.",
      );
    }
    // A dependency allowed to be skipped. The runtime gate fails on a skipped
    // job too, but a job that skips on ordinary pushes would make "verify"
    // permanently red, and the usual fix for that is to weaken the gate.
    if (job.if !== null) {
      fail(
        `parallel job "${job.id}" has its own if: (${job.if})`,
        "A job with a condition can be SKIPPED, and a skipped job ran none of its checks. " +
          "Every job in this workflow must run on every trigger.",
      );
    }
  }

  let gateStep = null;
  if (gate) {
    if (gate.if !== "always()") {
      fail(
        gate.if === null ? "the final verify job has no `if: always()`" : `the final verify job runs under if: ${gate.if}, not always()`,
        "Without always(), GitHub SKIPS this job as soon as one dependency fails or is cancelled, and a skipped " +
          "required check counts as passing for branch protection. The red run would be mergeable.",
      );
    }
    for (const job of others) {
      if (!gate.needs.includes(job.id)) {
        fail(
          `parallel job "${job.id}" is not in the final verify job's needs:`,
          `Its result is never read, so "${GATE_JOB}" can be green while "${job.id}" is red or still running.`,
        );
      }
    }
    for (const need of gate.needs) {
      if (!wf.jobs.some((j) => j.id === need)) {
        fail(`the final verify job needs "${need}", which is not a job in this workflow`, "GitHub rejects the file, so no check runs at all.");
      }
    }

    const candidates = gate.steps.filter((s) => commandLines(s.run).some((c) => c.includes(GATE_SCRIPT)));
    if (candidates.length !== 1) {
      fail(
        candidates.length === 0
          ? "the final verify job no longer checks its dependencies' results"
          : `the final verify job runs the result check ${candidates.length} times`,
        `Exactly one step must run \`${GATE_COMMAND}\`. With if: always() and no result check, "${GATE_JOB}" is green ` +
          "whatever happened in the jobs it waits for. An inline expression is not accepted in its place: the usual " +
          "one (`!contains(needs.*.result, 'failure')`) passes when a dependency was skipped or cancelled.",
      );
    } else {
      [gateStep] = candidates;
      const lines = commandLines(gateStep.run);
      if (lines.length !== 1 || lines[0] !== GATE_COMMAND) {
        fail(
          "the result-check step does not run the gate script on its own",
          `Expected the step's run to be exactly \`${GATE_COMMAND}\`; found: ${JSON.stringify(gateStep.run)}. ` +
            "Anything after it (`|| true`, a pipe, a second command) can replace its exit status.",
        );
      }
      if (gateStep.if !== null) {
        fail(
          `the result-check step is conditional (if: ${gateStep.if})`,
          "When the condition is false the step is skipped and the job passes without having read a single result.",
        );
      }
      if (normalizeExpr(gateStep.env[GATE_ENV_KEY]) !== normalizeExpr(GATE_ENV_VALUE)) {
        fail(
          `the result-check step is not given every dependency's result`,
          `Expected env ${GATE_ENV_KEY}: ${GATE_ENV_VALUE}; found: ${JSON.stringify(gateStep.env[GATE_ENV_KEY] ?? null)}. ` +
            "A narrower value hides the jobs it leaves out.",
        );
      }
    }
  }

  // ---- every shard of verify:core is run by a job the gate waits for ----
  topic = "shards";
  const entry = runnerEntryName(scripts);
  const labels = chainLabels(scripts);
  const shardJobs = new Map();
  let partition = null;
  if (!entry) {
    fail("no npm script invokes scripts/run-verify-core.mjs", "CI has no entry point that runs the verify:core chain without masking failures.");
  }
  if (!labels) {
    fail("package.json has no verify:core chain", "There is no roster of checks for CI to run.");
  } else {
    partition = partitionLinks(labels, named, rest);
    for (const problem of partition.problems) fail("the verify:core shards do not add up to the chain", problem);
    for (const name of partition.shards.keys()) shardJobs.set(name, []);
  }

  if (entry && partition) {
    const canonical = new RegExp(
      `^npm run ${escapeRe(entry)}(?: -- --shard(?:=| )([A-Za-z0-9_-]+))?(?: 2>&1 \\| tee [\\w./-]+)?$`,
    );
    for (const job of others) {
      for (const step of job.steps) {
        for (const command of commandLines(step.run)) {
          const mentions = new RegExp(`(^|[\\s;&|])npm run ${escapeRe(entry)}(\\s|$)`).test(command) || command.includes(RUNNER);
          if (!mentions) continue;
          const m = canonical.exec(command);
          if (!m) {
            fail(
              `job "${job.id}" runs verify:core in a form this guard does not accept`,
              `Found: ${command}. Accepted: \`npm run ${entry} -- --shard <name>\`, optionally followed by ` +
                "`2>&1 | tee <file>`. Anything else (`|| true`, a second command, extra flags) can change which " +
                "links run or what the step's exit status means.",
            );
            continue;
          }
          if (step.if !== null) {
            fail(
              `job "${job.id}" runs verify:core behind a condition (if: ${step.if})`,
              "When the condition is false the checks do not run and the job still succeeds.",
            );
            continue;
          }
          const shard = m[1] ?? null;
          if (shard !== null && !shardJobs.has(shard)) {
            fail(
              `job "${job.id}" asks for shard "${shard}", which does not exist`,
              `Known shards: ${[...shardJobs.keys()].join(", ")}. The runner refuses an unknown shard, so the job fails on every push.`,
            );
            continue;
          }
          for (const name of shard === null ? shardJobs.keys() : [shard]) shardJobs.get(name).push(job.id);
        }
      }
    }
    for (const [name, jobs] of shardJobs) {
      if (jobs.length > 0) continue;
      const held = partition.shards.get(name);
      fail(
        `shard "${name}" of verify:core is run by no job`,
        `${held.length} link(s) would never run in CI: ${held.slice(0, 6).join(", ")}${held.length > 6 ? ", ..." : ""}. ` +
          `Add a job that runs \`npm run ${entry} -- --shard ${name}\` and list it in the final verify job's needs:.`,
      );
    }
  }

  // ---- the type-check: reachable, and the gate waits for the job that runs it ----
  topic = "typecheck";
  let typecheckShard = null;
  let typecheckJobs = [];
  if (partition) {
    typecheckShard = [...partition.shards].find(([, held]) => held.includes(TYPECHECK_LINK))?.[0] ?? null;
    typecheckJobs = typecheckShard ? shardJobs.get(typecheckShard) ?? [] : [];
    if (typecheckShard && typecheckJobs.length === 0) {
      fail(
        `no job runs the shard that holds ${TYPECHECK_LINK}`,
        "This is the only type-check in the repo. `npx tsc --noEmit` at the root exits 0 without checking a file.",
      );
    }
    if (gate) {
      for (const jobId of typecheckJobs) {
        if (!gate.needs.includes(jobId)) {
          fail(
            `the final verify job does not depend on "${jobId}", the job that runs the type-check`,
            `"${GATE_JOB}" would report green without waiting for ${TYPECHECK_LINK}.`,
          );
        }
      }
    }
  }

  // ---- hazards of the same steps living in several jobs ----
  topic = "cannot-fail";
  for (const job of wf.jobs) {
    for (const step of job.steps) {
      if (step.run && /\|\s*tee\b/.test(step.run) && step.shell !== "bash") {
        fail(
          `a step in job "${job.id}" pipes into tee without \`shell: bash\``,
          `Step: ${step.name ?? commandLines(step.run)[0]}. The default shell has no pipefail, so the step's exit ` +
            "status is tee's and the step cannot fail. An explicit `shell: bash` runs with -o pipefail.",
        );
      }
    }
  }
  const nodeByJob = wf.jobs.map((job) => ({
    id: job.id,
    versions: job.steps.filter((s) => /^actions\/setup-node@/.test(s.uses ?? "")).map((s) => unquote(s.with["node-version"] ?? "")),
  }));
  const pinned = new Set(nodeByJob.flatMap((j) => j.versions));
  const unpinned = nodeByJob.filter((j) => j.versions.length === 0 && wf.jobs.find((w) => w.id === j.id).steps.length > 0);
  if (unpinned.length || pinned.size !== 1 || pinned.has("")) {
    fail(
      "the jobs do not all pin one Node version",
      `Found: ${nodeByJob.map((j) => `${j.id}=${j.versions.join("/") || "none"}`).join(", ")}. ` +
        "Every job must run actions/setup-node with the same node-version, or two halves of one gate grade the " +
        "tree on two runtimes.",
    );
  }

  return {
    failures,
    facts: {
      jobs: wf.jobs.map((j) => j.id),
      needs: gate ? gate.needs : [],
      entry,
      shardJobs: Object.fromEntries(shardJobs),
      shardSizes: partition ? Object.fromEntries([...partition.shards].map(([k, v]) => [k, v.length])) : {},
      links: labels ? labels.length : 0,
      typecheckShard,
      typecheckJobs,
      nodeVersion: pinned.size === 1 ? [...pinned][0] : null,
    },
  };
}

/**
 * The runtime half of the gate: given GitHub's toJSON(needs) and the workflow
 * file, decide whether "verify" may be green. A job passes only on the exact
 * result "success". "skipped", "cancelled", "failure", a missing job and an
 * unreadable input all fail.
 */
export function gradeNeeds({ needsJson, workflowText }) {
  const rows = [];
  let expected;
  try {
    expected = parseWorkflow(workflowText).jobs.map((j) => j.id).filter((id) => id !== GATE_JOB);
  } catch (error) {
    if (!(error instanceof WorkflowRefusal)) throw error;
    return { ok: false, rows, reason: `could not read the workflow file to learn which jobs must pass: ${error.message}` };
  }
  if (expected.length === 0) {
    return { ok: false, rows, reason: "the workflow defines no job other than the gate, so there is nothing to have passed." };
  }

  let needs;
  try {
    needs = JSON.parse(needsJson ?? "");
  } catch {
    return { ok: false, rows, reason: `${GATE_ENV_KEY} is missing or is not JSON, so no dependency result could be read.` };
  }
  if (needs === null || typeof needs !== "object" || Array.isArray(needs)) {
    return { ok: false, rows, reason: `${GATE_ENV_KEY} is not an object of job results.` };
  }

  for (const id of new Set([...expected, ...Object.keys(needs)])) {
    const present = Object.prototype.hasOwnProperty.call(needs, id);
    const result = present ? needs[id]?.result : undefined;
    rows.push({
      job: id,
      result: !present ? "not in needs" : typeof result === "string" && result ? result : "no result",
      ok: result === "success",
    });
  }
  const bad = rows.filter((r) => !r.ok);
  if (bad.length === 0) return { ok: true, rows, reason: null };
  const onlyCancelled = bad.every((r) => r.result === "cancelled");
  return {
    ok: false,
    rows,
    reason: onlyCancelled
      ? "the run was cancelled before every job finished (a newer push to the same branch does this). This commit was not verified."
      : `${bad.length} of ${rows.length} job(s) did not succeed: ${bad.map((r) => `${r.job} (${r.result})`).join(", ")}.`,
  };
}

/** Every `uses:` and command the workflow executes, in file order. */
export function listCommands(workflowText) {
  const out = [];
  for (const job of parseWorkflow(workflowText).jobs) {
    for (const step of job.steps) {
      const cond = step.if === null ? "" : `  [if: ${step.if}]`;
      if (step.uses) {
        const withText = Object.entries(step.with).map(([k, v]) => `${k}=${unquote(v)}`).join(", ");
        out.push({ job: job.id, command: `uses ${step.uses}${withText ? ` (${withText})` : ""}${cond}` });
      }
      for (const command of commandLines(step.run)) out.push({ job: job.id, command: `${command}${cond}` });
    }
  }
  return out;
}
