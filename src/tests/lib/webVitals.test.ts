/**
 * webVitals.test.ts
 *
 * Gaps covered:
 *   ✅ At most one row per vital per page; worst interaction wins
 *   ✅ pagehide hands the terminal batch to the beacon (MP-514)
 *   ✅ the terminal batch does NOT go through the awaited supabase import
 *   ✅ a beacon refusal hands the batch back instead of dropping it
 *   ✅ visibilitychange -> hidden takes the same terminal path
 *   ✅ a credential-less build degrades to the async path, not to silence
 *   ✅ a vital sent terminally is not dragged into a later batch
 *
 * That last one was VACUOUS as first written. It asserted the 5s timer does not
 * re-send an already-flushed vital — but the success branch cancels that timer,
 * so the fire it named never happens and the assertion held even with
 * `pending.clear()` deleted. It passed 7/7 under the very mutation it was
 * written to catch. Caught by mutating instead of trusting the green; the
 * replacement arms a NEW timer with a fresh vital, which is what makes the
 * leftover batch observable.
 *
 *   ✅ hover events (interactionId 0) never become INP, however slow (2026-10-07)
 *   ✅ the INP row names its event, target and phases
 *
 * Missing / not yet tested:
 *   ❌ a batch over MAX_BEACON_BYTES (beacon refuses on size, not on network)
 *   ❌ url stamping across a route change between enqueue() and flush()
 *
 * MP-524: this file used to hold exactly one test, and it graded only the 5s
 * timer flush through the supabase insert. flushTerminal() -- the whole of the
 * MP-514 fix -- was never executed here: no pagehide, no visibilitychange, no
 * beaconAnalyticsRows. check-telemetry-unload-sync grades that path at the
 * SOURCE SHAPE (its Contract D requires the handler to hand the batch to the
 * beacon) but a shape check cannot see semantics. This passes all five of its
 * contracts and silently destroys every terminal batch the beacon refuses:
 *
 *     const batch = Array.from(pending.values());
 *     pending.clear();                                 // moved BEFORE the beacon
 *     if (beaconAnalyticsRows(buildRows(batch))) return;
 *     void flush();                                    // flushes an empty pending
 *
 * That is the darker failure Contract D's own header says it exists to prevent
 * -- going dark rather than going late. The refusal test below is the one that
 * catches it. track.ts got this coverage in MP-523; webVitals is the sibling
 * caller the sweep stopped one file short of.
 *
 * fetch is stubbed for the whole file, for the reason track.test.ts documents:
 * the beacon issues a REAL request to PostgREST and the vitest worker normally
 * exits before a fire-and-forget request completes. That is a race this suite
 * happens to win, not a property it holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const insert = vi.fn().mockResolvedValue({ error: null });

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn(() => ({ insert })),
  },
}));

type ObserverCallback = (list: { getEntries: () => unknown[] }) => void;

class FakePerformanceObserver {
  static callbacks = new Map<string, ObserverCallback>();

  constructor(private readonly callback: ObserverCallback) {}

  observe(options: { type: string }) {
    FakePerformanceObserver.callbacks.set(options.type, this.callback);
  }

  static emit(type: string, entries: unknown[]) {
    FakePerformanceObserver.callbacks.get(type)?.({ getEntries: () => entries });
  }
}

/** Stands in for the network the beacon writes to. See the file header. */
let fetchSpy: ReturnType<typeof vi.spyOn>;

/**
 * Rows the beacon actually handed to PostgREST, across every call.
 *
 * Deliberately not an exact call-count assertion. initWebVitals() registers
 * window listeners that vi.resetModules() cannot take back, so each test leaves
 * a listener behind closed over its own module-scoped `pending` map. Grade what
 * was carried, not how many neighbours also spoke -- MP-523 proved that exact
 * counts here go red in-suite and green in isolation without the contract
 * changing either time.
 */
function beaconRows(): Array<Record<string, unknown>> {
  return fetchSpy.mock.calls.flatMap((c) =>
    JSON.parse(String((c[1] as RequestInit | undefined)?.body ?? "[]"))
  );
}

/** Rows that reached the awaited supabase path, across every call. */
function insertedRows(): Array<Record<string, unknown>> {
  return insert.mock.calls.flatMap((c) => c[0] as Array<Record<string, unknown>>);
}

/** Find a vital row by the value it carried — unique per test by construction. */
function rowWithValue(rows: Array<Record<string, unknown>>, value: number) {
  return rows.find((r) => (r.properties as { value?: number } | undefined)?.value === value);
}

/**
 * Drain a dynamic import resolved off the fake-timer scheduler. Same bridge
 * track.test.ts uses, and for the same reason: flush() opens with
 * `await import("@/integrations/supabase/client")`.
 */
async function flushMicrotasks() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  insert.mockClear();
  FakePerformanceObserver.callbacks.clear();
  vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
  sessionStorage.clear();
  // beacon.ts reads these at module scope, so they must be stubbed before the
  // beforeEach resetModules re-imports it. A test that leaves them to the
  // ambient environment is grading the environment: locally .env.local
  // supplies them and the beacon runs; in CI that file is gitignored and
  // absent, the beacon returns false at its credential check, and every
  // terminal assertion below quietly changes meaning. MP-523b paid for this
  // one with a red pipeline on main after a green run on this machine.
  vi.stubEnv("VITE_SUPABASE_URL", "https://stub.supabase.co");
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "stub-publishable-key");
  fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(new Response(null, { status: 201 })));
});

afterEach(() => {
  // MP-540: vi.unstubAllGlobals() does NOT undo vi.spyOn, so a test that mocks
  // document.visibilityState and does not restore it hands "hidden" to every
  // test that follows. That leak was present and inert until this file started
  // grading visibility: initWebVitals() reads visibilityState to decide whether
  // the page was loaded in the background, so a leaked "hidden" makes the two
  // MP-514 terminal tests assert against a module that is correctly discarding
  // everything. Restore per-file rather than per-test — the next author to add
  // a spy here should not have to know this.
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchSpy.mockRestore();
  vi.useRealTimers();
});

describe("web-vitals telemetry", () => {
  it("writes at most one row per vital and keeps the worst interaction", async () => {
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    initWebVitals();

    FakePerformanceObserver.emit("event", [
      { duration: 80, interactionId: 1 },
      { duration: 420, interactionId: 2 },
      { duration: 160, interactionId: 3 },
      { duration: 20, interactionId: 4 },
    ]);
    FakePerformanceObserver.emit("largest-contentful-paint", [
      { startTime: 900 },
      { startTime: 1_800 },
    ]);
    FakePerformanceObserver.emit("layout-shift", [
      { value: 0.04, hadRecentInput: false },
      { value: 0.02, hadRecentInput: false },
      { value: 0.5, hadRecentInput: true },
    ]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(insert).toHaveBeenCalledTimes(1);
    const rows = insert.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.event_name === "web_vital.INP")).toMatchObject({
      properties: { value: 420, rating: "needs-improvement" },
    });
    expect(rows.every((row) => typeof row.session_id === "string")).toBe(true);

    FakePerformanceObserver.emit("event", [{ duration: 900, interactionId: 5 }]);
    FakePerformanceObserver.emit("layout-shift", [{ value: 0.3, hadRecentInput: false }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(insert).toHaveBeenCalledTimes(1);
  });
});

describe("web-vitals rows from our own robots", () => {
  afterEach(() => { Reflect.deleteProperty(navigator, "webdriver"); });

  it.each([[true, " HeadlessAutomation"], [false, ""]])("webdriver %s sends the browser name plus '%s', on both send paths", async (webdriver, suffix) => {
    Object.defineProperty(navigator, "webdriver", { value: webdriver, configurable: true });
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    const timed = webdriver ? 1_511 : 1_512;
    FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: timed }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(rowWithValue(insertedRows(), timed)?.user_agent).toBe(`${navigator.userAgent}${suffix}`);

    const leaving = webdriver ? 611 : 612;
    FakePerformanceObserver.emit("event", [{ duration: leaving, interactionId: 1 }]);
    window.dispatchEvent(new Event("pagehide"));
    expect(rowWithValue(beaconRows(), leaving)?.user_agent).toBe(`${navigator.userAgent}${suffix}`);
  });
});

describe("web-vitals INP counts interactions only (2026-10-07)", () => {
  it("ignores a slower hover entry and records the click that was the real interaction", async () => {
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    const button = document.createElement("button");
    button.id = "hero-cta";
    FakePerformanceObserver.emit("event", [
      // what prod / delivered at 4x CPU: the cursor crossing the hero during hydration
      { name: "pointerover", duration: 784, interactionId: 0, startTime: 100, processingStart: 700, processingEnd: 710, target: button },
      { name: "mouseover", duration: 784, startTime: 100, processingStart: 700, processingEnd: 710, target: button },
      { name: "click", duration: 464, interactionId: 7, startTime: 2_000, processingStart: 2_300, processingEnd: 2_340, target: button },
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    const rows = insert.mock.calls.at(-1)?.[0] as Array<Record<string, unknown>>;
    const inp = rows.find((row) => row.event_name === "web_vital.INP");
    expect(inp).toMatchObject({
      properties: {
        value: 464,
        rating: "needs-improvement",
        event: "click",
        target: "button#hero-cta",
        input_delay: 300,
        processing: 40,
        presentation: 124,
      },
    });
  });

  it("writes no INP row at all for a visit that only hovered", async () => {
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    FakePerformanceObserver.emit("event", [{ name: "pointerover", duration: 900, interactionId: 0, startTime: 50 }]);
    FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 1_234 }]);
    await vi.advanceTimersByTimeAsync(5_000);
    const rows = insert.mock.calls.at(-1)?.[0] as Array<Record<string, unknown>>;
    expect(rows.map((row) => row.event_name)).toEqual(["web_vital.LCP"]);
  });
});

/**
 * The MP-514 terminal path. Every test here emits ONE LCP with a value unique
 * to that test, so rows can be attributed without counting calls.
 */
describe("web-vitals terminal flush (MP-514)", () => {
  async function initWithLcp(value: number) {
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: value }]);
  }

  it("pagehide hands the terminal batch to the beacon", async () => {
    await initWithLcp(1_234);

    window.dispatchEvent(new Event("pagehide"));

    // Synchronous by construction: beaconAnalyticsRows issues the fetch with no
    // await ahead of it, which is the entire point of the module.
    const row = rowWithValue(beaconRows(), 1_234);
    expect(row).toBeDefined();
    expect(row?.event_name).toBe("web_vital.LCP");
  });

  it("does not route the terminal batch through the awaited supabase import", async () => {
    await initWithLcp(2_345);

    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();

    // The supabase-js path is the FALLBACK now. If it carried this vital, the
    // beacon did not — and MP-514 measured that path as never arriving on a
    // real unload.
    expect(rowWithValue(insertedRows(), 2_345)).toBeUndefined();
  });

  it("a beacon that cannot be issued hands the batch back instead of dropping it", async () => {
    // A real refusal, not a stubbed return value: beaconAnalyticsRows catches a
    // throwing fetch and reports false, which is the branch under test.
    fetchSpy.mockImplementation(() => {
      throw new Error("network stack refused the request");
    });

    await initWithLcp(3_456);

    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();

    // beacon.ts: "a false return means the caller still owns those rows". On a
    // tab-switch hide the document survives and the async path still works, so
    // the batch must be written late — never silently discarded. This is the
    // assertion that fails under the pending.clear()-before-the-beacon
    // refactor, which every contract in check-telemetry-unload-sync accepts.
    const row = rowWithValue(insertedRows(), 3_456);
    expect(row).toBeDefined();
    expect(row?.event_name).toBe("web_vital.LCP");
  });

  it("visibilitychange to hidden takes the same terminal path", async () => {
    await initWithLcp(4_567);

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    // MP-525: dispatch AT the document with bubbles:true, which is what the
    // browser does. The old window.dispatchEvent reached only a window-scoped
    // listener, so it pinned the one implementation that depends on bubbling
    // and went RED against the safer document listener -- proven by mutation.
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));

    expect(rowWithValue(beaconRows(), 4_567)).toBeDefined();
  });

  it("a build with no supabase credentials degrades to the async path, not to silence", async () => {
    // The condition CI runs in. beacon.ts returns false when either credential
    // is missing, so the terminal batch takes the awaited path MP-514 proved
    // never lands on a real unload — the rows are not dropped, but on a true
    // page exit they would not arrive either. Graded here so a credential-less
    // build is a known, named degradation rather than something a future author
    // rediscovers from a red pipeline.
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "");

    await initWithLcp(5_678);

    window.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();

    expect(rowWithValue(beaconRows(), 5_678)).toBeUndefined();
    expect(rowWithValue(insertedRows(), 5_678)).toBeDefined();
  });

  it("a vital sent terminally is not dragged into a later batch", async () => {
    await initWithLcp(6_789);

    window.dispatchEvent(new Event("pagehide"));
    expect(rowWithValue(beaconRows(), 6_789)).toBeDefined();

    // A hide is not always an exit: the visitor tab-switches away and comes
    // back. flushTerminal must have emptied `pending`, or the next vital to
    // start a timer drags the already-sent LCP along with it and the row is
    // written twice.
    //
    // This scenario is what makes the contract observable at all. Asserting
    // "the 5s timer does not re-send it" proves nothing — the success branch
    // CANCELS that timer, so the fire never happens and the assertion holds
    // even when `pending.clear()` is deleted. A fresh vital is what arms a new
    // timer and exposes the leftover batch.
    FakePerformanceObserver.emit("event", [{ duration: 300, interactionId: 1 }]);
    await vi.advanceTimersByTimeAsync(5_000);

    const late = insertedRows();
    expect(rowWithValue(late, 300)).toBeDefined();
    expect(rowWithValue(late, 6_789)).toBeUndefined();
  });

  /**
   * MP-540. A background-loaded tab reports an honest LCP of "however long
   * until the user looked at me", and 5.9% of this instance's live LCP rows are
   * that number rather than a paint time — 45.7% of every "poor" verdict.
   *
   * These import the REAL module: a test that restates the rule proves only
   * that the restatement is self-consistent (MP-274).
   */
  it("discards an LCP from a tab that was already hidden when it loaded", async () => {
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();

      // 14 hours — the shape of this instance's worst live row (50,596s).
      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 50_596_000 }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      expect(rowWithValue(insertedRows(), 50_596_000)).toBeUndefined();
      expect(rowWithValue(beaconRows(), 50_596_000)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps an LCP from a tab that was visible when it loaded", async () => {
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();

      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 1834 }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      // The positive control. Without it the test above passes on a module that
      // discards everything, which is the failure mode that matters here:
      // silence reads exactly like a clean instrument.
      expect(rowWithValue(insertedRows(), 1834)).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("discards an LCP that arrives after the page was hidden mid-visit", async () => {
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();

      spy.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));

      // Buffered observers replay: this entry is delivered now but is timed far
      // beyond the hide, so it measures the return, not the paint.
      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 3_949_430 }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      expect(rowWithValue(insertedRows(), 3_949_430)).toBeUndefined();
      expect(rowWithValue(beaconRows(), 3_949_430)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });


});

/**
 * 2026-10-07: LCP rows carried only value + rating, so a slow page could be
 * graded but never diagnosed. /dashboard desktop read p75 3.0s over 72 real
 * sessions and no lab run can reach that page logged out. These import the
 * REAL module and drive describeLcp through the observer.
 */
describe("LCP attribution", () => {
  function stubTimings(nav: Record<string, number>, resources: Array<Record<string, unknown>>) {
    return vi.spyOn(performance, "getEntriesByType").mockImplementation(((type: string) => {
      if (type === "navigation") return [nav];
      if (type === "resource") return resources;
      return [];
    }) as unknown as typeof performance.getEntriesByType);
  }

  function lcpRow(value: number) {
    return rowWithValue(insertedRows(), value)?.properties as Record<string, unknown> | undefined;
  }

  it("names a text element and puts everything after TTFB in render_delay", async () => {
    const spy = stubTimings({ responseStart: 420 }, []);
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();
      const h1 = document.createElement("h1");
      h1.className = "stat-card big extra";
      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 3012, element: h1 }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      const p = lcpRow(3012);
      expect(p).toMatchObject({ lcp_element: "h1.stat-card.big", ttfb: 420, load_delay: 0, load_time: 0, render_delay: 2592 });
    } finally {
      spy.mockRestore();
    }
  });

  it("splits an image LCP into its request phases, which sum to the LCP", async () => {
    const url = "https://cdn.example/avatars/user-8f3a.png";
    const spy = stubTimings({ responseStart: 300 }, [{ name: url, requestStart: 900, fetchStart: 850, responseEnd: 1700 }]);
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();
      const img = document.createElement("img");
      img.id = "hero";
      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 2100, element: img, url }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      const p = lcpRow(2100) as Record<string, number> | undefined;
      expect(p).toMatchObject({ lcp_element: "img#hero", ttfb: 300, load_delay: 600, load_time: 800, render_delay: 400 });
      expect(p!.ttfb + p!.load_delay + p!.load_time + p!.render_delay).toBe(2100);
      // The resource URL can carry a user id; it must never reach the row.
      expect(JSON.stringify(rowWithValue(insertedRows(), 2100))).not.toContain("user-8f3a");
    } finally {
      spy.mockRestore();
    }
  });

  it("still writes the LCP row when timing APIs throw", async () => {
    const spy = vi.spyOn(performance, "getEntriesByType").mockImplementation(() => {
      throw new Error("no timing");
    });
    try {
      const { initWebVitals } = await import("@/shared/lib/webVitals");
      initWebVitals();
      FakePerformanceObserver.emit("largest-contentful-paint", [{ startTime: 1777 }]);
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks();

      expect(lcpRow(1777)).toMatchObject({ value: 1777, lcp_element: null, ttfb: 0, render_delay: 1777 });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("CLS attribution", () => {
  it("names the element behind the biggest jump, never its text, and skips shifts the visitor caused", async () => {
    const { initWebVitals } = await import("@/shared/lib/webVitals");
    initWebVitals();
    const card = document.createElement("section");
    card.setAttribute("data-testid", "roster");
    card.append("Jane Client");
    const at = (y: number, height: number) => ({ y, height });
    FakePerformanceObserver.emit("layout-shift", [
      { value: 0.05, startTime: 400, hadRecentInput: false, sources: [{ node: document.body, previousRect: at(0, 10), currentRect: at(5, 10) }] },
      { value: 0.2, startTime: 1800.4, hadRecentInput: false, sources: [{ node: card.firstChild, previousRect: at(100, 200), currentRect: at(301, 180) }] },
      { value: 0.9, startTime: 2000, hadRecentInput: true, sources: [{ node: document.body, previousRect: at(0, 1), currentRect: at(9, 1) }] },
      { value: 0.01, startTime: 2100, hadRecentInput: false },
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    const rows = insert.mock.calls.flatMap((call) => call[0]) as Array<{ event_name: string; properties: Record<string, unknown> }>;
    const cls = rows.find((row) => row.event_name === "web_vital.CLS")!;
    expect(cls.properties).toMatchObject({ shift_element: "section[data-testid=roster]", shift_value: 0.2, shift_at: 1800, shift_dy: 201, shift_dh: -20 });
    expect(cls.properties.value).toBeCloseTo(0.26);
    expect(JSON.stringify(cls)).not.toContain("Jane");
  });
});
