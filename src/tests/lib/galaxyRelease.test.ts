import { describe, expect, it } from "vitest";
import { LIVE_PREVIEW_CHECK, gateSeen, inReleaseWindow, queuedFor, validateCandidate } from "../../../scripts/galaxy-release.mjs";

const sha = "1".repeat(40);
const checks = [
  { name: "verify", workflowName: "Verify core checks", conclusion: "SUCCESS" },
  { context: "Vercel – apex-financial", state: "SUCCESS" },
];
const candidate = {
  state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: sha,
  headRepositoryOwner: { login: "samcom593-creator" }, headRepository: { name: "rebuild-brighten-sparkle" },
  statusCheckRollup: checks,
};
describe("nighttime Galaxy promotion", () => {
  it.each([
    ["2026-12-02T04:59:59Z", false], ["2026-12-02T05:00:00Z", true],
    ["2026-12-02T11:59:59Z", true], ["2026-12-02T12:00:00Z", false],
    ["2026-06-02T05:00:00Z", true], ["2026-06-02T12:00:00Z", false],
  ])("uses Phoenix time at %s", (timestamp, open) => {
    expect(inReleaseWindow(new Date(timestamp as string))).toBe(open);
  });
  it("allows a checked same-repository commit", () => {
    expect(() => validateCandidate(candidate, sha)).not.toThrow();
  });
  it("ignores the second Vercel project once its builds are off or failing", () => {
    expect(LIVE_PREVIEW_CHECK).toBe("Vercel – apex-financial");
    const decoy = { context: "Vercel – rebuild-brighten-sparkle", state: "FAILURE" };
    expect(() => validateCandidate({ ...candidate, statusCheckRollup: [...checks, decoy] }, sha)).not.toThrow();
  });
  const unnamed = {
    context: "Vercel", state: "SUCCESS",
    targetUrl: "https://vercel.com/samcom593-creators-projects/apex-financial/9MsgDyEK9mXhVjk5iech3fxF5Lw6",
  };
  it("accepts the unnamed check when it links to the live project", () => {
    expect(() => validateCandidate({ ...candidate, statusCheckRollup: [checks[0], unnamed] }, sha)).not.toThrow();
  });
  it.each([
    { state: "FAILURE" }, { state: "PENDING" }, { targetUrl: null },
    { targetUrl: "https://vercel.com/samcom593-creators-projects/rebuild-brighten-sparkle/abc" },
    { targetUrl: "https://example.com/samcom593-creators-projects/apex-financial/abc" },
  ])("rejects the unnamed check when it fails or is not the live project %#", (change) => {
    expect(() => validateCandidate({ ...candidate, statusCheckRollup: [checks[0], { ...unnamed, ...change }] }, sha)).toThrow();
  });
  it.each([
    { state: "CLOSED" }, { isDraft: true }, { baseRefName: "other" },
    { headRefOid: "2".repeat(40) }, { headRepositoryOwner: { login: "another-org" } },
    { statusCheckRollup: [] }, { statusCheckRollup: [checks[0]] },
    { statusCheckRollup: [checks[1]] },
    { statusCheckRollup: [{ ...checks[0], conclusion: "FAILURE" }, checks[1]] },
    { statusCheckRollup: [{ ...checks[0], workflowName: "different workflow" }, checks[1]] },
    { statusCheckRollup: [checks[0], { ...checks[1], state: "PENDING" }] },
    // Only the live project's preview proves the release builds: the unlinked second project and the
    // unnamed check without a link to the live project do not.
    { statusCheckRollup: [checks[0], { context: "Vercel – rebuild-brighten-sparkle", state: "SUCCESS" }] },
    { statusCheckRollup: [checks[0], { context: "Vercel", state: "SUCCESS" }] },
    { statusCheckRollup: [checks[0], checks[1], { ...checks[1], state: "FAILURE" }] },
  ])("rejects an unverified candidate %#", (changes) => {
    expect(() => validateCandidate({ ...candidate, ...changes }, sha)).toThrow();
  });
  it("ties the queue marker to its pull request and current successful status", () => {
    const marker = { context: "galaxy/night-ready", state: "success", description: "PR #18 queued for the Phoenix night window" };
    expect(queuedFor(18, [marker])).toBe(true);
    expect(queuedFor(19, [marker])).toBe(false);
    expect(queuedFor(18, [{ ...marker, state: "pending" }, marker])).toBe(false);
    expect(queuedFor(18, [])).toBe(false);
  });
});

describe("waiting for GitHub to apply the release gate", () => {
  const noWait = async () => {};
  it("merges once the PR is no longer blocked", async () => {
    const states = ["BLOCKED", "BLOCKED", "CLEAN"];
    let reads = 0;
    expect(await gateSeen("1", { read: () => states[reads++], wait: noWait })).toBe(true);
    expect(reads).toBe(3);
  });
  it("keeps waiting while GitHub is still working the answer out", async () => {
    const states = ["UNKNOWN", "BLOCKED", "UNKNOWN", "CLEAN"];
    let reads = 0;
    expect(await gateSeen("1", { read: () => states[reads++], wait: noWait })).toBe(true);
    expect(reads).toBe(4);
  });
  it("gives up after its tries and lets the merge report the refusal", async () => {
    let reads = 0;
    expect(await gateSeen("1", { read: () => { reads++; return "BLOCKED"; }, wait: noWait, tries: 3 })).toBe(false);
    expect(reads).toBe(3);
  });
});
