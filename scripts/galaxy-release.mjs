// Run from a trusted copy of main. The release marker applies to one reviewed commit.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repo = "samcom593-creator/rebuild-brighten-sparkle";
export const LIVE_PREVIEW_CHECK = "Vercel – apex-financial";
// Vercel drops the project name from the check when only one project is linked to the repo. That happened on
// 2026-12-25, when rebuild-brighten-sparkle was unlinked. The bare name counts only when its link opens a
// deployment of the live project.
const livePreviewLink = /^https:\/\/vercel\.com\/[^/]+\/apex-financial\/[^/]+$/;
export function isLivePreview(check) {
  return check.context === LIVE_PREVIEW_CHECK ||
    (check.context === "Vercel" && livePreviewLink.test(check.targetUrl || ""));
}
const readyContext = "galaxy/night-ready";
const gateContext = "galaxy/release-window";
const site = "https://galaxyfinancial.org";

export function inReleaseWindow(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Phoenix", hour: "2-digit", hourCycle: "h23",
  }).format(now));
  return hour >= 22 || hour < 5;
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }).trim();
}

function api(path, ...args) {
  return JSON.parse(gh(["api", `repos/${repo}/${path}`, ...args]));
}

function post(sha, context, state, description) {
  const result = api(`statuses/${sha}`, "--method", "POST", "-f", `context=${context}`, "-f", `state=${state}`, "-f", `description=${description}`);
  if (result.state !== state || result.context !== context) throw new Error("GitHub did not confirm the release status.");
}

export function queuedFor(number, statuses) {
  const marker = statuses.find(s => s.context === readyContext);
  return marker?.state === "success" && marker.description === `PR #${number} queued for the Phoenix night window`;
}

function showQueue() {
  const pages = JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls?state=open&base=main&per_page=100`]));
  const ready = [];
  for (const pr of pages.flat()) {
    if (pr.draft || pr.head.repo?.full_name !== repo) continue;
    const statuses = api(`commits/${pr.head.sha}/status`).statuses;
    if (queuedFor(pr.number, statuses)) ready.push({ number: pr.number, sha: pr.head.sha });
  }
  console.log(JSON.stringify(ready.sort((a, b) => a.number - b.number)));
}

function loadPR(number) {
  return JSON.parse(gh(["pr", "view", number, "-R", repo, "--json",
    "state,isDraft,baseRefName,headRefOid,headRepository,headRepositoryOwner,mergeable,mergeStateStatus,mergeCommit,statusCheckRollup"]));
}

export function validateCandidate(pr, sha) {
  if (pr.state !== "OPEN" || pr.isDraft || pr.baseRefName !== "main" || pr.headRefOid !== sha ||
      `${pr.headRepositoryOwner?.login}/${pr.headRepository?.name}` !== repo) {
    throw new Error("Expected an open, ready, same-repository main PR at the exact supplied commit.");
  }
  const verify = pr.statusCheckRollup.filter(c => c.name === "verify" && c.workflowName === "Verify core checks");
  // The preview that counts is the live site's own Vercel project, apex-financial (it owns galaxyfinancial.org and
  // has the env vars). Since 2026-12-18 Vercel names checks "Vercel – <project>". The second project linked to
  // this repo, rebuild-brighten-sparkle, served no domain and was unlinked on 2026-12-25 because every push built
  // twice (2026-12-19: build minutes were 97% of the Vercel bill). Do not gate on it.
  const preview = pr.statusCheckRollup.filter(isLivePreview);
  if (!verify.length || verify.some(c => c.conclusion !== "SUCCESS") || !preview.length || preview.some(c => c.state !== "SUCCESS")) {
    throw new Error("The required test suite and Vercel preview must both pass on this commit.");
  }
}

// GitHub takes a few seconds to apply a new commit status to a PR's merge state. Merging right after
// posting the gate was refused as "the base branch policy prohibits the merge" (PR #313, 2026-12-09),
// leaving the gate pending. Wait until the PR is no longer BLOCKED, up to 60 seconds. While GitHub is
// still recomputing it answers UNKNOWN, which is not a yes: merging on it was refused the same way
// (PR #323, 2026-12-09).
export async function gateSeen(number, { read = () => loadPR(number).mergeStateStatus, wait = ms => new Promise(r => setTimeout(r, ms)), tries = 12 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (!["BLOCKED", "UNKNOWN"].includes(read())) return true;
    await wait(5000);
  }
  return false;
}

async function productionReady(mainSha) {
  const read = async path => {
    const response = await fetch(site + path, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (!response.ok) throw new Error(`Production ${path} returned HTTP ${response.status}.`);
    return response.json();
  };
  const [version, readiness] = await Promise.all([read("/version.json"), read("/readiness")]);
  if (version.id !== mainSha.slice(0, 8) || readiness.ok !== true || readiness.database !== "reachable" ||
      readiness.environment !== "production" || !readiness.version || !mainSha.startsWith(readiness.version)) {
    throw new Error("Wait for the current production build and database to pass readiness.");
  }
}

async function main([mode, number, sha, reason]) {
  if (mode === "list" && !number) return showQueue();
  if (mode === "live" && /^[a-f0-9]{40}$/.test(number || "") && !sha) {
    await productionReady(number);
    console.log(`Production is serving ${number} and the database is ready.`);
    return;
  }
  if (!["check", "queue", "publish", "incident"].includes(mode) || !/^[1-9]\d*$/.test(number || "") || !/^[a-f0-9]{40}$/.test(sha || "")) {
    throw new Error("Usage: node scripts/galaxy-release.mjs check|queue|publish|incident PR FULL_SHA [incident reason]");
  }
  if (mode === "publish" && !inReleaseWindow()) throw new Error("Night releases start at 10 p.m. and stop at 5 a.m. Phoenix.");
  if (mode === "incident" && (!reason?.trim() || reason.length > 95)) throw new Error("Provide the owner-authorized incident reason, up to 95 characters.");
  const pr = loadPR(number);
  validateCandidate(pr, sha);
  if (mode === "queue") {
    post(sha, gateContext, "pending", "Waiting for nighttime promotion");
    post(sha, readyContext, "success", `PR #${number} queued for the Phoenix night window`);
    console.log(`Queued PR #${number} at ${sha}.`);
    return;
  }
  if (Number(gh(["api", `repos/${repo}/compare/main...${sha}?per_page=1`, "--jq", ".behind_by"])) !== 0 || pr.mergeable !== "MERGEABLE") {
    throw new Error("Update this PR against main and verify the new commit before release.");
  }
  if (mode !== "incident") await productionReady(gh(["api", `repos/${repo}/git/ref/heads/main`, "--jq", ".object.sha"]));
  if (mode === "check") { console.log("Candidate and current production passed. No changes made."); return; }
  if (mode === "publish") {
    if (!queuedFor(number, api(`commits/${sha}/status`).statuses)) throw new Error("This exact PR commit is not queued.");
    if (!inReleaseWindow()) throw new Error("The night release window has closed.");
  }
  let confirmed = false;
  try {
    post(sha, gateContext, "success", mode === "incident" ? reason : "Night window open for this verified commit");
    await gateSeen(number);
    gh(["pr", "merge", number, "-R", repo, "--squash", "--match-head-commit", sha]);
    const merged = loadPR(number);
    if (merged.state !== "MERGED" || !merged.mergeCommit?.oid) throw new Error("GitHub has not confirmed the merge.");
    confirmed = true;
    console.log(`Merged PR #${number} at ${merged.mergeCommit.oid}. Verify that revision on the live website.`);
  } finally {
    // A merge conflict, head change, or required review must never leave a daytime pass.
    if (!confirmed) post(sha, gateContext, "pending", "Promotion did not complete");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
