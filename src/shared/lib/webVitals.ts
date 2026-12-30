// wave-19 (2026-06-04): supabase pulled out of module-scope static graph.
// flush() only runs >=5s after the first observed vital (LCP/CLS/INP). Lazy-
// loading the supabase chunk inside flush() removes this edge from the eager
// landing graph.

import { beaconAnalyticsRows } from "@/shared/telemetry/beacon";

interface VitalEntry {
  name: string;
  value: number;
  rating?: "good" | "needs-improvement" | "poor";
  /**
   * MP-513: the page this vital was OBSERVED on, captured in enqueue(). A web
   * vital is a per-page measurement, so the page must be read when the entry is
   * made, not when the batch drains up to 5s later -- by then the user may be on
   * another route and the metric is filed against a page that never produced it.
   */
  url: string | null;
  /** INP: which interaction and where its time went (describeInteraction). LCP: which element and phase (describeLcp). CLS: the biggest single jump (describeShift). */
  attribution?: InteractionAttribution | LcpAttribution | ShiftAttribution;
}

interface InteractionAttribution {
  event: string;
  target: string | null;
  input_delay: number;
  processing: number;
  presentation: number;
}

/**
 * The four phases LCP is made of, using the web-vitals library's definitions,
 * so a slow row says what to fix. ttfb is the server and edge; load_delay and
 * load_time are the LCP image's request (both 0 for a text element); and
 * render_delay is everything after that before the paint, which on a
 * client-rendered page is JS, auth and data. The four sum to the LCP value
 * (within rounding).
 *
 * Added 2026-10-07 for the admin pages: /dashboard desktop read p75 3.0s over
 * 72 real sessions, and a lab run cannot reach a logged-in page without a
 * session this bot does not hold. The field row is the only place that can
 * name the slow element there.
 */
interface LcpAttribution {
  lcp_element: string | null;
  ttfb: number;
  load_delay: number;
  load_time: number;
  render_delay: number;
}

/**
 * The biggest single jump behind a CLS value. shift_element is what MOVED, not what
 * pushed it: look just above it. dy is how far it moved and dh how much it grew, in px.
 */
interface ShiftAttribution {
  shift_element: string | null;
  shift_value: number;
  shift_at: number;
  shift_dy: number;
  shift_dh: number;
}

interface LcpEntry extends PerformanceEntry {
  readonly element?: Element | null;
  readonly url?: string;
}

interface LayoutShiftEntry extends PerformanceEntry {
  readonly hadRecentInput: boolean;
  readonly value: number;
  /** Largest area first, up to five. */
  readonly sources?: ReadonlyArray<{ readonly node?: Node | null; readonly previousRect: DOMRectReadOnly; readonly currentRect: DOMRectReadOnly }>;
}

interface EventTimingEntry extends PerformanceEntry {
  readonly duration: number;
  /** 0 (or absent) for events that are not part of a user interaction: hover, pointer enter/leave, mouse moves. */
  readonly interactionId?: number;
  readonly processingStart?: number;
  readonly processingEnd?: number;
  readonly target?: EventTarget | null;
}

interface EventTimingObserverInit extends PerformanceObserverInit {
  durationThreshold: number;
}

// One row per vital per page is enough to diagnose user experience. Event
// Timing emits one entry for every interaction; pushing every entry produced
// 28,875 web_vital.INP rows in 24 hours (94% of all analytics writes) from only
// ~95 browsing sessions. Keep the worst value observed until the batch flushes,
// then ignore later entries for that vital on this page.
const pending = new Map<string, VitalEntry>();
const reported = new Set<string>();
let flushTimer: number | undefined;
let initialized = false;

/**
 * MP-540: the instant this page first became hidden, in `performance.now()`
 * time — Infinity while it has never been hidden.
 *
 * LCP is reported against navigation start, so a tab opened in the BACKGROUND
 * (cmd-click, session restore, a link opened "in new tab") does not paint until
 * the user finally looks at it, and the browser then reports a perfectly honest
 * LCP of however long that took. Measured on this instance over the 1,261 LCP
 * rows written since the dedupe deployed: 74 (5.9%) exceed 60s and the largest
 * is 50,596s — 14 hours. No page paints in 14 hours; that number is a
 * measurement of when Sam's visitor came back to the tab.
 *
 * It is not inert. 162 of those rows are rated "poor", and 74 of the 162
 * (45.7%) are poor ONLY because of this — so the obvious next build, the
 * Check #8 speed gate this bot's charter has always named, would have paged
 * about pages that are fine. Fix the operand before anything grades it.
 *
 * The rule is the web-vitals library's: discard any entry observed at or after
 * the first hide. A background tab is hidden from t=0, so firstHiddenTime is 0
 * and every one of its entries is correctly discarded.
 */
let firstHiddenTime = Infinity;

function markHidden(at: number) {
  if (at < firstHiddenTime) firstHiddenTime = at;
}

/**
 * True when an entry was observed after the page had already been hidden, so
 * its timing describes the user's attention rather than the page's speed.
 *
 * A missing startTime coerces to 0, which is the conservative direction: under
 * a firstHiddenTime of 0 (loaded in the background) it discards, rather than
 * admitting an untimed entry from a page that was never looked at.
 */
function observedWhileHidden(entry: { startTime?: number }) {
  return (entry.startTime ?? 0) >= firstHiddenTime;
}

function telemetrySessionId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const key = "apex.telemetry.session";
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(key, created);
    return created;
  } catch { // empty-catch-allow:telemetry-fire-and-forget
    return null;
  }
}

/**
 * Where an interaction landed, without reading anything a visitor typed or
 * anything rendered about them: tag plus id, else data-testid, else the first
 * two classes. analytics_events accepts anonymous inserts, so text content is
 * never read. null when the element was already gone from the DOM, which React
 * re-renders make common.
 */
function describeTarget(target: EventTarget | null | undefined): string | null {
  if (!target || typeof (target as Element).tagName !== "string") return null;
  const el = target as Element;
  let out = el.tagName.toLowerCase();
  const testId = el.getAttribute?.("data-testid");
  if (el.id) out += `#${el.id}`;
  else if (testId) out += `[data-testid=${testId}]`;
  else if (typeof el.className === "string" && el.className.trim()) {
    out += `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`;
  }
  return out.slice(0, 80);
}

/**
 * The three phases INP is made of, so a slow row says what to fix: a long
 * input_delay means the main thread was busy before the handler ran (hydration,
 * a long task), processing is the handler itself, presentation is the render
 * and paint after it. duration is rounded to 8ms by the browser, so phases are
 * clamped at 0 rather than reported as small negatives.
 */
function describeInteraction(entry: EventTimingEntry): InteractionAttribution {
  const start = entry.startTime;
  const pStart = entry.processingStart ?? start;
  const pEnd = entry.processingEnd ?? pStart;
  return {
    event: entry.name,
    target: describeTarget(entry.target),
    input_delay: Math.max(0, Math.round(pStart - start)),
    processing: Math.max(0, Math.round(pEnd - pStart)),
    presentation: Math.max(0, Math.round(start + entry.duration - pEnd)),
  };
}

/**
 * Never throws and never reads the resource URL: an avatar or document URL can
 * carry a user id, and analytics_events accepts anonymous inserts. Only the
 * element descriptor (describeTarget's rules) and four durations are written.
 */
function describeLcp(entry: LcpEntry): LcpAttribution {
  const lcp = entry.startTime;
  let ttfb = 0;
  let requestStart = 0;
  let responseEnd = 0;
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | (PerformanceNavigationTiming & { activationStart?: number })
      | undefined;
    const activation = nav?.activationStart ?? 0;
    ttfb = Math.max(0, (nav?.responseStart ?? 0) - activation);
    const res = entry.url
      ? (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).find((r) => r.name === entry.url)
      : undefined;
    if (res) {
      requestStart = Math.max(ttfb, (res.requestStart || res.fetchStart) - activation);
      responseEnd = Math.max(requestStart, res.responseEnd - activation);
    }
  } catch { // empty-catch-allow:telemetry-fire-and-forget
  }
  // Text, or an image whose resource entry is gone or cross-origin: no request
  // phase can be named, so its time is not invented; it all lands in render_delay.
  if (!responseEnd) requestStart = responseEnd = ttfb;
  // Clamp every boundary to the LCP itself so the four phases always sum to it.
  ttfb = Math.min(ttfb, lcp);
  requestStart = Math.min(requestStart, lcp);
  responseEnd = Math.min(responseEnd, lcp);
  return {
    lcp_element: describeTarget(entry.element),
    ttfb: Math.round(ttfb),
    load_delay: Math.round(requestStart - ttfb),
    load_time: Math.round(responseEnd - requestStart),
    render_delay: Math.round(lcp - responseEnd),
  };
}

/** describeTarget's rules: never any text. A moved text node is named by its parent. */
function describeShift(entry: LayoutShiftEntry): ShiftAttribution {
  const source = entry.sources?.[0];
  const node = source?.node;
  return {
    shift_element: describeTarget(node?.nodeType === 3 ? node.parentElement : node),
    shift_value: Math.round(entry.value * 1000) / 1000,
    shift_at: Math.round(entry.startTime ?? 0),
    shift_dy: source ? Math.round(source.currentRect.y - source.previousRect.y) : 0,
    shift_dh: source ? Math.round(source.currentRect.height - source.previousRect.height) : 0,
  };
}

function buildRows(batch: VitalEntry[]) {
  const sessionId = telemetrySessionId();
  return batch.map((v) => ({
    event_name: `web_vital.${v.name}`,
    event_category: "performance",
    properties: v.attribution ? { value: v.value, rating: v.rating, ...v.attribution } : { value: v.value, rating: v.rating },
    url: v.url,
    user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
    session_id: sessionId,
  }));
}

async function flush() {
  if (flushTimer !== undefined) window.clearTimeout(flushTimer);
  flushTimer = undefined;
  if (pending.size === 0) return;
  const batch = Array.from(pending.values());
  pending.clear();
  for (const vital of batch) reported.add(vital.name);
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    await supabase.from("analytics_events").insert(buildRows(batch));
  } catch { // empty-catch-allow:telemetry-fire-and-forget
    // swallow — vitals telemetry must not break the app
  }
}

/**
 * MP-514: the flush used when the document is going away. See beacon.ts — a
 * network call placed after `await` in a pagehide handler is never issued at
 * all, so every terminal vitals batch was lost. LCP in particular is usually
 * still in `pending` when a bounce visitor leaves, which is exactly the
 * session whose load performance is worth knowing about.
 *
 * `pending` is only cleared once the request is issued; otherwise the entries
 * are handed back to flush(), which still works on a tab-switch hide.
 */
function flushTerminal() {
  if (pending.size === 0) return;
  const batch = Array.from(pending.values());
  if (beaconAnalyticsRows(buildRows(batch))) {
    pending.clear();
    for (const vital of batch) reported.add(vital.name);
    if (flushTimer !== undefined) window.clearTimeout(flushTimer);
    flushTimer = undefined;
    return;
  }
  void flush();
}

function enqueue(entry: Omit<VitalEntry, "url">) {
  if (reported.has(entry.name)) return;
  const stamped: VitalEntry = {
    ...entry,
    url: typeof window !== "undefined" ? window.location.pathname : null,
  };
  const existing = pending.get(stamped.name);
  if (!existing || stamped.value >= existing.value) pending.set(stamped.name, stamped);
  // Fixed window, not a debounce: continuous interaction must not keep an
  // ever-growing batch alive forever. Map cardinality is capped by vital name.
  if (flushTimer === undefined) flushTimer = window.setTimeout(() => void flush(), 5000);
}

export function initWebVitals() {
  if (initialized || typeof window === "undefined" || typeof PerformanceObserver === "undefined") return;
  initialized = true;
  // A page that is ALREADY hidden when this runs was loaded in the background:
  // firstHiddenTime 0 discards every one of its entries, which is the whole
  // point. Read here rather than at module scope so the value describes this
  // page load and not whenever the chunk happened to be imported.
  firstHiddenTime = document.visibilityState === "hidden" ? 0 : Infinity;

  // LCP
  try {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1] as LcpEntry | undefined;
      if (last && !observedWhileHidden(last)) enqueue({ name: "LCP", value: last.startTime, rating: last.startTime < 2500 ? "good" : last.startTime < 4000 ? "needs-improvement" : "poor", attribution: describeLcp(last) });
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch { // empty-catch-allow:telemetry-fire-and-forget
  }

  // CLS
  try {
    let cls = 0;
    let worst = 0;
    let attribution: ShiftAttribution | undefined;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as LayoutShiftEntry[]) {
        if (entry.hadRecentInput) continue;
        cls += entry.value;
        // Described as it happens: the element can be gone by the time the batch drains.
        if (entry.value > worst) {
          worst = entry.value;
          attribution = describeShift(entry);
        }
      }
      enqueue({ name: "CLS", value: cls, rating: cls < 0.1 ? "good" : cls < 0.25 ? "needs-improvement" : "poor", attribution });
    }).observe({ type: "layout-shift", buffered: true });
  } catch { // empty-catch-allow:telemetry-fire-and-forget
  }

  // INP / FID via event timing
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as EventTimingEntry[]) {
        // DELIBERATELY NOT guarded on firstHiddenTime, unlike LCP above. Two of
        // this instance's 596 live INP rows are inflated by a backgrounded
        // frame, and the guard that would remove them also discards every
        // interaction a visitor makes after their first tab-switch — which is
        // ordinary behaviour, not a defect, and a far larger population than
        // the two rows. LCP is reported once against navigation start, so
        // discarding it post-hide costs nothing; INP accumulates over the whole
        // visit. Buying a 0.34% cleanup with an unmeasured share of real
        // interactions is the trade this repo keeps calling a fix.
        //
        // Only entries with an interactionId are interactions. The "event" type
        // also delivers pointerover / pointerenter / mouseover / pointerout as a
        // cursor crosses the page, each with interactionId 0, and while the page
        // is still hydrating they report the same long frame a click would. INP
        // as Chrome and the web-vitals library define it ignores them; this
        // observer did not. Measured against prod / on 2026-10-07 (Playwright,
        // 1440x900, cursor moving during load, one click): 367 of the 370
        // entries over 40ms were hover events, and the worst value written was
        // a pointerover at 408ms (real click 368ms) at 1x CPU and 784ms (real
        // click 464ms) at 4x. Phones do not hover, which is why only desktop
        // read over the bar. It also made "has an INP row" true for a visitor
        // who never clicked or typed, which applyFieldProgress.ts reads as
        // proof of engagement.
        if (entry.interactionId && entry.duration > 40) {
          enqueue({
            name: "INP",
            value: entry.duration,
            rating: entry.duration < 200 ? "good" : entry.duration < 500 ? "needs-improvement" : "poor",
            attribution: describeInteraction(entry),
          });
        }
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 40 } as EventTimingObserverInit);
  } catch { // empty-catch-allow:telemetry-fire-and-forget
  }

  // MP-525 moved this from `window` to `document`: visibilitychange is dispatched
  // AT the Document and reaches a window-scoped listener only by BUBBLING.
  // MP-528 MEASURED the flag MP-525 called unobservable from this repo's test env
  // -- real Chrome 151, page genuinely hidden, both positive controls green:
  // event.bubbles is TRUE and a window listener DOES receive it. So the pre-MP-525
  // window form was NOT losing tab-switch terminal batches; nothing was recovered
  // by the move. The document form is kept because it is correct under BOTH values
  // of a flag this code should not have to assume, and matches the six other
  // visibilitychange registrations in src/. Re-measure any time:
  //   node scripts/measure-visibilitychange-bubbles.mjs   (exit 1 = it stopped bubbling)
  // pagehide is different and deliberately left on window: it is fired AT the Window.
  // The hide instant must be recorded BEFORE the batch drains: buffered
  // observers replay entries after the fact, and an entry that arrives once the
  // page is hidden has to be judged against a firstHiddenTime that already
  // knows about this hide.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      markHidden(performance.now());
      flushTerminal();
    }
  });
  window.addEventListener("pagehide", () => {
    markHidden(performance.now());
    flushTerminal();
  });
}
