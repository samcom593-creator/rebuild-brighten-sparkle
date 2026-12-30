import { describe, expect, it } from "vitest";
import { PULSE_LABEL, pulseSummary, quietFor, voicemailSummary } from "@/lib/galaxyDialPulse";

describe("dial pulse", () => {
  it("says the dialer is working before any result", () => {
    expect(pulseSummary(null)).toMatch(/calling for you/);
    expect(pulseSummary({ ok: true, dialed: 0 })).toMatch(/calling for you/);
  });
  it("leads with voicemails skipped and always says how many reached the agent", () => {
    expect(pulseSummary({ ok: true, dialed: 28, vm: 12, na: 11, bad: 4, you: 1, window_min: 10 }))
      .toBe("Last 10 min: 28 called · 12 voicemails skipped for you · 11 no answer · 4 dead numbers · 1 live to you");
    expect(pulseSummary({ ok: true, dialed: 3, vm: 1, you: 0 })).toBe("Last 10 min: 3 called · 1 voicemail skipped for you · 0 live to you");
  });
  it("shows agents a rolling voicemail count without revealing queue inventory", () => {
    expect(voicemailSummary({ ok: true, campaign: "GXUSVET", vm: 12, dialed: 45 }))
      .toBe("12 voicemails skipped · last 10 min");
    expect(voicemailSummary({ ok: true, campaign: "GXUSVET", vm: 1, window_min: 5 }))
      .toBe("1 voicemail skipped · last 5 min");
    expect(voicemailSummary({ ok: true, campaign: "GXUSVET" })).toMatch(/^0 voicemails skipped/);
    expect(voicemailSummary({ ok: false, vm: 12 })).toBe("Dialer activity");
  });
  it("labels every kind in plain words", () => {
    expect(PULSE_LABEL.vm).toMatch(/Voicemail/);
    expect(PULSE_LABEL.you).toMatch(/sent to you/);
  });
  it("measures quiet time from the last call", () => {
    expect(quietFor({ ok: true, last_at: 1000 }, 1_060_000)).toBe(60);
    expect(quietFor({ ok: false }, 1_060_000)).toBeNull();
  });
});

import { lineStates, lineTypes, moveTarget, pickLine, readySinceOf, QUIET_MOVE_MS, type DialLine } from "@/lib/galaxyDialPulse";
const L = (id: string, o: Partial<DialLine> = {}): DialLine => ({ id, on: true, ready: 1000, dials: 0, live: 0, drops: 0, dialed10: 0, live10: 0, ...o });

describe("all states, agent picks the type", () => {
  const lines = [L("GXMIFEX", { dials: 291, live: 0, ready: 5184 }), L("GXAZFEX", { ready: 2360, dialed10: 8, live10: 2 }), L("GXAZVET", { ready: 1480 }), L("GXMIVET", { dials: 100, live: 9 })];
  it("starts a type on the state with the most real conversations per dial", () => {
    expect(pickLine("FEX", lines)).toBe("GXAZFEX");
    expect(pickLine("VET", lines)).toBe("GXMIVET");
  });
  it("skips lines with no leads or switched off", () => {
    expect(pickLine("FEX", [L("GXAZFEX", { ready: 0 }), L("GXMIFEX", { on: false })])).toBeNull();
  });
  it("lists types and states from the seat", () => {
    expect(lineTypes(["GXMIFEX", "GXAZVET", "GXTEST", "GXPOOL"], ["VET", "FEX", "GEN"])).toEqual(["VET", "FEX"]);
    expect(lineStates(["GXMIFEX", "GXAZVET", "GXAZFEX"])).toEqual(["AZ", "MI"]);
  });
  it("moves after 30 seconds on Ready to another state of the same type, never sooner", () => {
    expect(QUIET_MOVE_MS).toBe(30_000);
    const t0 = 1_000_000;
    expect(moveTarget({ campaign: "GXMIFEX", readySince: t0, now: t0 + QUIET_MOVE_MS - 1, lines, tried: [] })).toBeNull();
    expect(moveTarget({ campaign: "GXMIFEX", readySince: t0, now: t0 + QUIET_MOVE_MS, lines, tried: [] })).toBe("GXAZFEX");
  });
  it("keeps a producing line unless another has a better recent pickup rate", () => {
    const current = L("GXMDVET", { live10: 2, dialed10: 10 });
    const other = L("GXTXVET", { live10: 2, dialed10: 12 });
    const choose = (source: DialLine) => moveTarget({ campaign: source.id, readySince: 0, now: 30_000, lines: [source, other], tried: [] });
    expect(choose(current)).toBeNull();
    expect(choose({ ...current, ready: 0 })).toBe(other.id);
    expect(moveTarget({ campaign: current.id, readySince: 0, now: 30_000, lines: [other], tried: [] })).toBeNull();
  });
  it("has nowhere to go when the agent has one state, or every other line was tried", () => {
    const t0 = 0;
    expect(moveTarget({ campaign: "GXMIFEX", readySince: t0, now: QUIET_MOVE_MS, lines: [L("GXMIFEX")], tried: [] })).toBeNull();
    expect(moveTarget({ campaign: "GXMIFEX", readySince: t0, now: QUIET_MOVE_MS, lines, tried: ["GXAZFEX"] })).toBeNull();
  });
});

describe("readySinceOf", () => {
  it("takes the latest of start, last ready and last live person", () => {
    expect(readySinceOf(1_000, 5_000, [{ at: 9, k: "you" }, { at: 20, k: "vm" }])).toBe(9_000);
    expect(readySinceOf(1_000, 5_000, [{ at: 2, k: "you" }])).toBe(5_000);
    expect(readySinceOf(7_000, 5_000, undefined)).toBe(7_000);
  });
});

describe("shared lines", () => {
  it("reads GXUS lines as every state for one lead type", async () => {
    const { campaignLabel, parseCampaign } = await import("@/lib/galaxyDialer");
    expect(parseCampaign("GXUSFEX")).toEqual({ state: "US", type: "FEX" });
    expect(campaignLabel("GXUSVET")).toBe("All states · Veterans");
    expect(campaignLabel("GXMDVET")).toBe("Maryland · Veterans");
    expect(lineTypes(["GXUSFEX", "GXUSVET", "GXTEST"], ["VET", "FEX"])).toEqual(["VET", "FEX"]);
  });
});

it("keeps the Veterans fallback inside assigned state lines and skips previously tried queues", () => {
  const source = L("GXWIVET", { dials: 493, live: 16, dialed10: 46, live10: 1 });
  const choose = (queues: DialLine[], tried: string[] = []) => moveTarget({
    campaign: source.id, now: 45_000, readySince: 0, lines: [source, ...queues], tried,
  });
  expect(choose([L("GXWIGEN", { ready: 1595 }), L("GXWIFEX", { ready: 635 })])).toBe("GXWIFEX");
  expect(choose([L("GXWIFEX")], ["GXWIFEX"])).toBeNull();
  expect(choose([L("GXUSFEX"), L("GXTXGEN"), L("GXWIBEN"), L("GXWIFEX", { ready: 0 })])).toBeNull();
  expect(choose([L("GXWIGEN", { on: false }), L("GXWIFEX", { dials: 100, live: 0 })])).toBeNull();
});

it("exhausts assigned ordinary state pools before beneficiary and excludes nationwide lines", () => {
  const choose = (...lines: DialLine[]) => moveTarget({ campaign: "GXHIGEN", readySince: 0, now: 30_000,
    lines: [L("GXHIGEN", { ready: 0 }), L("GXUSGEN"), L("GXILBEN"), ...lines], tried: [] });
  expect(choose(L("GXKYFEX", { ready: 1 }))).toBe("GXKYFEX");
  expect(choose(L("GXLAVET"), L("GXOHGEN"))).toBe("GXOHGEN");
  expect(choose(L("GXOHGEN", { on: false }))).toBe("GXILBEN");
});

it("only advances an empty owner queue to a stocked assigned line in the same state, in order", () => {
  const afterEmpty = ["GXHIVET", "GXHIBEN", "GXHIFEX"];
  const args = { campaign: "GXHIVET", readySince: 0, now: 90_000, tried: [], afterEmpty,
    lines: [L("GXHIVET", { ready: 0 }), L("GXHIFEX", { ready: 175 }), L("GXHIBEN", { ready: 35 }), L("GXAZBEN")] };
  expect(moveTarget(args)).toBe("GXHIBEN");
  expect(moveTarget({ ...args, lines: [L("GXHIVET"), L("GXHIBEN")] })).toBeNull();
  expect(moveTarget({ ...args, lines: [L("GXHIVET", { ready: 0 }), L("GXAZBEN")] })).toBeNull();
  expect(moveTarget({ ...args, lines: [L("GXHIVET", { ready: 0 }), L("GXHIBEN", { on: false }), L("GXHIFEX")] })).toBe("GXHIFEX");
  expect(moveTarget({ ...args, campaign: "GXHIBEN", lines: [L("GXHIBEN", { ready: 0 }), L("GXHIFEX")] })).toBe("GXHIFEX");
  expect(moveTarget({ ...args, campaign: "GXHIFEX", lines: [L("GXHIFEX", { ready: 0 }), L("GXHIVET")] })).toBeNull();
});

it("recovers a stalled line without returning to tried or dropped queues", () => {
  const lines = [L("GXWIFEX"), L("GXOHFEX"), L("GXILFEX", {drops: 1}), L("GXTXVET")];
  const args = {campaign: "GXWIFEX", lines, now: 60_000, readySince: 0, tried: []};
  expect(moveTarget({...args, now: 59_999})).toBeNull();
  expect(moveTarget(args)).toBe("GXOHFEX");
  expect(moveTarget({...args, tried: ["GXOHFEX"]})).toBeNull();
});

it("prefers a line reaching people recently over a larger quiet queue", () => {
  const quiet = L("GXWIVET", {dials: 100, live: 8, dialed10: 30, live10: 0});
  const better = L("GXOHVET", {dials: 100, live: 6, dialed10: 20, live10: 3, ready: 90});
  expect(pickLine("VET", [quiet, better])).toBe(better.id);
  expect(pickLine("VET", [quiet, {...better, drops: 1}])).toBe(quiet.id);
});
