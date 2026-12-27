import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DialPulse } from "@/lib/galaxyDialPulse";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { useQuietLineMover } from "@/hooks/useQuietLineMover";

const mocks = vi.hoisted(() => ({ send: vi.fn(), pulse: {} as DialPulse }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: mocks.pulse }) }));
vi.mock("@/lib/galaxyDialer", () => ({ LEAD_TYPES: { VET: "Veterans", FEX: "Final expense" }, campaignLabel: (id: string) => id, sendDialerCommand: mocks.send }));
vi.mock("@/lib/galaxyDialerQueries", () => ({ loadPulse: vi.fn(), pulseKey: (id: string) => [id] }));

const state = useDialerEngine.getState;
const line = { login: "fixture", pass: "fixture" };

beforeEach(() => {
  vi.useFakeTimers();
  mocks.send.mockReset().mockResolvedValue(true);
  state().start("fixture", "GXAZGEN");
  state().setCallStatus("ready");
  const row = { on: true, dials: 0, live: 0, drops: 0, dialed10: 0, live10: 0 };
  mocks.pulse = { ok: true, taken_at: new Date().toISOString(), campaign: "GXAZGEN",
    lines: [{ ...row, id: "GXAZGEN", ready: 0 }, { ...row, id: "GXOHGEN", ready: 25 }] };
});
afterEach(() => { cleanup(); state().restart(); vi.useRealTimers(); });

function mountMover() {
  return renderHook(() => useQuietLineMover(useDialerEngine(s => s.run), line, true));
}

it("checks at 30 seconds and preserves a call arriving during the native logout", async () => {
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(29_999));
  expect(mocks.send).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
  act(() => state().setCallStatus("incall"));
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(state().run?.campaign).toBe("GXAZGEN");
  act(() => state().setCallStatus("dispo"));
  expect(state().run?.campaign).toBe("GXAZGEN");
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXOHGEN");
});

it("stays on the current line with stale inventory or while paused", async () => {
  mocks.pulse.taken_at = new Date(Date.now() - 120_000).toISOString();
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(32_000));
  act(() => state().setCallStatus("paused"));
  mocks.pulse.taken_at = new Date().toISOString();
  await act(() => vi.advanceTimersByTimeAsync(32_000));
  expect(mocks.send).not.toHaveBeenCalled();
});

function startVeterans() {
  state().start("fixture", "GXOHVET");
  state().setCallStatus("ready");
  mocks.pulse = { ...mocks.pulse, campaign: "GXOHVET",
    lines: mocks.pulse.lines?.map((row, index) => ({ ...row, id: index ? "GXKYVET" : "GXOHVET" })) };
}

it("resumes a Ready Veterans session once after the destination's default login pause", async () => {
  startVeterans();
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXKYVET");
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send.mock.calls).toEqual([[line, { fn: "logout" }], [line, { fn: "resume" }]]);
  act(() => state().setCallStatus("paused"));
  await act(() => vi.advanceTimersByTimeAsync(70_000));
  expect(mocks.send).toHaveBeenCalledTimes(2);
});

it.each(["non-login pause", "manual control"] as const)("keeps the destination paused on %s", async (reason) => {
  startVeterans();
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  act(() => state().setCallStatus("offline"));
  if (reason === "manual control") act(() => state().markManualControl(true));
  act(() => state().setCallStatus("paused", reason === "manual control"));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
});

it("honors a Pause request while the old line is still confirming logout", async () => {
  startVeterans();
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  act(() => state().markManualControl(true));
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXOHVET");
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
});

it("tries a stocked assigned same-state pool after 45 quiet seconds and resumes only the login pause", async () => {
  startVeterans();
  const row = mocks.pulse.lines![0];
  mocks.pulse.lines = [
    { ...row, ready: 30, dials: 100, live: 1 },
    { ...row, id: "GXKYFEX", ready: 999 },
    { ...row, id: "GXOHGEN", ready: 600, drops: 1 },
    { ...row, id: "GXOHFEX", ready: 100 },
  ];
  mountMover();
  await act(() => vi.advanceTimersByTimeAsync(44_000));
  expect(mocks.send).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXOHFEX");
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send).toHaveBeenLastCalledWith(line, { fn: "resume" });
});

const both = (fexReady = 40) => {
  const row = { on: true, dials: 0, live: 0, drops: 0, dialed10: 0, live10: 0 };
  state().start("fixture", "GXOHVET");
  mocks.pulse = { ok: true, taken_at: new Date().toISOString(), campaign: "GXOHVET", lines: [
    { ...row, id: "GXOHVET", ready: 50 }, { ...row, id: "GXOHFEX", ready: fexReady }, { ...row, id: "GXKYFEX", ready: fexReady && 900 },
  ] };
};
const mountWith = (enabled: boolean) => renderHook(() => useQuietLineMover(useDialerEngine(s => s.run), line, enabled));

it.each([["an agent", true], ["a seat with automatic moves disabled", false]] as const)("switches lead type for %s and keeps calling", async (_who, enabled) => {
  both();
  act(() => state().setCallStatus("ready"));
  mountWith(enabled);
  act(() => state().askType("FEX"));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
  expect(state().run?.campaign).toBe("GXOHVET");
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXKYFEX");
  expect(state().typeAsk).toBeNull();
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send).toHaveBeenLastCalledWith(line, { fn: "resume" });
  expect(mocks.send).toHaveBeenCalledTimes(2);
});

it("never switches during a call or before its result is saved", async () => {
  both();
  act(() => state().setCallStatus("incall"));
  mountWith(true);
  act(() => state().askType("FEX"));
  for (const status of ["incall", "dead", "dispo", "saved"]) {
    act(() => state().setCallStatus(status));
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(mocks.send).not.toHaveBeenCalled();
  }
  act(() => state().setCallStatus("ready"));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
});

it("leaves a paused agent paused after the switch", async () => {
  both();
  act(() => state().setCallStatus("paused"));
  mountWith(true);
  act(() => state().askType("FEX"));
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXKYFEX");
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
  expect(state().moveNote?.text).toContain("Press Start calling");
});

it("a Pause pressed during the switch still switches, and does not start calling", async () => {
  both();
  act(() => state().setCallStatus("ready"));
  mountWith(true);
  act(() => state().askType("FEX"));
  act(() => state().markManualControl(true));
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXKYFEX");
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(line, { fn: "logout" });
});

it("stays put and says so when that type has nobody to call", async () => {
  both(0);
  act(() => state().setCallStatus("ready"));
  mountWith(true);
  act(() => state().askType("FEX"));
  expect(mocks.send).not.toHaveBeenCalled();
  expect(state().typeAsk).toBeNull();
  expect(state().moveNote?.text).toBe("No Final expense leads can be called right now. Staying on your current line.");
});

it("stays on the line when the dialer refuses or ignores the sign-out, and can be tapped again", async () => {
  both();
  act(() => state().setCallStatus("ready"));
  mountWith(false);
  mocks.send.mockResolvedValueOnce(false);
  await act(async () => { state().askType("FEX"); await vi.advanceTimersByTimeAsync(1); });
  expect(state().moveNote?.text).toContain("Couldn't switch");
  await act(async () => { state().askType("FEX"); await vi.advanceTimersByTimeAsync(1); });
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(state().typeAsk).toBe("FEX");
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(state().typeAsk).toBeNull();
  expect(state().run?.campaign).toBe("GXOHVET");
  await act(async () => { state().askType("FEX"); await vi.advanceTimersByTimeAsync(1); });
  expect(mocks.send).toHaveBeenCalledTimes(3);
});

it("goes back to the line they were on when they tap back during the sign-out", async () => {
  both();
  act(() => state().setCallStatus("ready"));
  mountWith(true);
  act(() => state().askType("FEX"));
  act(() => state().askType(null));
  act(() => state().setCallStatus("offline"));
  expect(state().run?.campaign).toBe("GXOHVET");
  act(() => state().setCallStatus("paused", true));
  expect(mocks.send).toHaveBeenLastCalledWith(line, { fn: "resume" });
});
