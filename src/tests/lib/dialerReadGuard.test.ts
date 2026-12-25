import { afterEach, describe, expect, it, vi } from "vitest";
import { dialerReadGuard } from "@/lib/dialerReadGuard";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
const ok = { data: "ready", error: null };
afterEach(() => { vi.useRealTimers(); });

describe("dialer read protection", () => {
  it("drops overlapping timer ticks but catches up once after a live burst", async () => {
    let finish!: (value: typeof ok) => void;
    const request = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(ok);
    const receive = vi.fn();
    const guard = dialerReadGuard(request, receive, vi.fn(), 6000);
    const pending = guard.read();
    await guard.read();
    await guard.read(true);
    await guard.read(true);
    expect(request).toHaveBeenCalledTimes(1);
    finish(ok);
    await pending;
    expect(request).toHaveBeenCalledTimes(2);
    expect(receive).toHaveBeenCalledTimes(2);
  });
  it("backs off failures and returns immediately to normal after live recovery", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce({error:true}).mockResolvedValue(ok);
    const guard = dialerReadGuard(request, vi.fn(), vi.fn(), 6000);
    await guard.read();
    await guard.read();
    expect(request).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2500);
    await guard.read();
    vi.advanceTimersByTime(2500);
    await guard.read();
    expect(request).toHaveBeenCalledTimes(2);
    guard.recovered();
    await guard.read();
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("preserves live call state when a slower response arrives", async () => {
    const receive = vi.fn();
    const guard = dialerReadGuard(async () => ok, receive, vi.fn(), 6000);
    const read = guard.read();
    guard.recovered();
    await read;
    expect(receive).not.toHaveBeenCalled();
  });
  it("aborts timed out reads and ignores unfinished work after navigation", async () => {
    vi.useFakeTimers();
    const failed = vi.fn(), receive = vi.fn();
    const guard = dialerReadGuard(signal => new Promise<typeof ok>(resolve =>
      signal.addEventListener("abort", () => resolve(ok))), receive, failed, 6000);
    const pending = guard.read();
    await vi.advanceTimersByTimeAsync(6000);
    await pending;
    expect(failed).toHaveBeenCalledTimes(1);
    const next = guard.read(true);
    guard.stop();
    await next;
    expect(receive).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
