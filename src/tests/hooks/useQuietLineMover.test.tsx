import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DialPulse } from "@/lib/galaxyDialPulse";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { useQuietLineMover } from "@/hooks/useQuietLineMover";

const mocks = vi.hoisted(() => ({ send: vi.fn(), pulse: {} as DialPulse }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: mocks.pulse }) }));
vi.mock("@/lib/galaxyDialer", () => ({ campaignLabel: (id: string) => id, sendDialerCommand: mocks.send }));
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
