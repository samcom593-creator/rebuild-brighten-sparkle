import { describe, expect, it } from "vitest";
import { PULSE_LABEL, pulseSummary, quietFor } from "@/lib/galaxyDialPulse";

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
  it("labels every kind in plain words", () => {
    expect(PULSE_LABEL.vm).toMatch(/Voicemail/);
    expect(PULSE_LABEL.you).toMatch(/sent to you/);
  });
  it("measures quiet time from the last call", () => {
    expect(quietFor({ ok: true, last_at: 1000 }, 1_060_000)).toBe(60);
    expect(quietFor({ ok: false }, 1_060_000)).toBeNull();
  });
});
