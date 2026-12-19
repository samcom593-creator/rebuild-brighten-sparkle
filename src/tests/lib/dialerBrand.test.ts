import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DIALER, DIALER_LABEL, SUPPORT_DESK_PATH } from "@/lib/dialerBrand";

// Sam 2026-12-18: the ReadyMode dialer still imports calls, so readymode_* tables, RPCs and fields stay. Agent copy on
// the call tabs never names the vendor and never links out to its site; it reads "dialer" / "your calls".
const CALL_TAB_FILES = [
  "src/components/calltraining/MyCallRecordings.tsx",
  "src/components/calltraining/TrainingCallAudit.tsx",
  "src/components/calltraining/TrainingScorecard.tsx",
  "src/components/calltraining/TrainingCallSources.tsx",
  "src/components/calltraining/MyCallsPanel.tsx",
];

/** Drops data identifiers (readymode_dialer_calls, ready_in_readymode, the "readymode" evidence key, the dispositions module). */
const withoutIdentifiers = (source: string) => source
  .replace(/^import .*$/gm, "")
  .replace(/\w*readymode_\w+/gi, "")
  .replace(/\w+_readymode\b/gi, "")
  .replace(/readymodeDispositions/g, "")
  .replace(/"readymode"\s*(\||:)/g, "")
  .replace(/^\s*readymode:\s/gm, "");

describe("dialer brand", () => {
  it("labels never name the vendor", () => {
    expect(DIALER).toBe("dialer");
    for (const label of Object.values(DIALER_LABEL)) expect(label).not.toMatch(/ready\s*mode|agentlink|quoter/i);
    expect(SUPPORT_DESK_PATH).toBe("/dashboard/help?tab=desk");
  });

  it.each(CALL_TAB_FILES)("%s carries no ReadyMode copy or outbound ReadyMode link", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).not.toMatch(/readymode\.com/i);
    expect(source).not.toMatch(/Open Readymode Call Logs/i);
    expect(withoutIdentifiers(source)).not.toMatch(/ready\s*mode/i);
  });
});
