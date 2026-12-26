import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const url = (n: number | string) => `https://db.test/rest/v1/rpc/${n}`;
type Held = { url: string; finish: () => void };

describe("boundedFetch queue", () => {
  let held: Held[];
  let boundedFetch: typeof fetch;

  beforeEach(async () => {
    held = [];
    vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) => new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException("Aborted", "AbortError"));
      if (init?.signal?.aborted) return abort();
      init?.signal?.addEventListener("abort", abort);
      held.push({ url: input, finish: () => resolve(new Response("ok")) });
    })));
    vi.resetModules();
    ({ boundedFetch } = await import("@/integrations/supabase/boundedFetch"));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const fillSlots = () => Array.from({ length: 6 }, (_, i) => boundedFetch(url(i)));

  it("rejects a queued request as soon as it is cancelled, without sending it", async () => {
    fillSlots();
    const stop = new AbortController();
    const outcome = vi.fn();
    boundedFetch(url("queued"), { signal: stop.signal }).catch((e: Error) => outcome(e.name));
    await settle();
    expect(outcome).not.toHaveBeenCalled();
    stop.abort();
    await settle();
    expect(outcome).toHaveBeenCalledWith("AbortError");
    expect(held.map((h) => h.url)).not.toContain(url("queued"));
  });

  it("keeps the cap and the order when a request in the middle of the line leaves", async () => {
    fillSlots();
    const stop = new AbortController();
    void boundedFetch(url("a"));
    const cancelled = expect(boundedFetch(url("b"), { signal: stop.signal })).rejects.toThrow("Aborted");
    void boundedFetch(url("c"));
    await settle();
    stop.abort();
    await cancelled;
    expect(held).toHaveLength(6);
    held[0].finish();
    await settle();
    expect(held.map((h) => h.url).slice(6)).toEqual([url("a")]);
    held[1].finish();
    await settle();
    expect(held.map((h) => h.url).slice(6)).toEqual([url("a"), url("c")]);
  });

  it("gives the slot back when a request is cancelled after it started", async () => {
    fillSlots();
    const stop = new AbortController();
    const cancelled = expect(boundedFetch(url("d"), { signal: stop.signal })).rejects.toThrow("Aborted");
    void boundedFetch(url("e"));
    await settle();
    held[0].finish();
    await settle();
    expect(held.at(-1)?.url).toBe(url("d"));
    stop.abort();
    await cancelled;
    await settle();
    expect(held.at(-1)?.url).toBe(url("e"));
    expect(held).toHaveLength(8);
  });
});
