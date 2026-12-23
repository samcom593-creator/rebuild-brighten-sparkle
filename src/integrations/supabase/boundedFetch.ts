// boundedFetch — caps how many Supabase/PostgREST requests are in flight at once.
//
// Why: dense dashboards (AgentCommandDashboard, business-analytics, book-of-business)
// fire ~70-90 queries on first paint. That burst overwhelmed the connection pooler,
// which returned HTTP 500 on random requests ("Failed to fetch", "liveApps query
// error", blank KPI tiles). Capping concurrency spreads the burst over ~1-2s and
// keeps every request under the pooler's limit — zero data/query changes, the whole
// page just loads reliably instead of flickering.
//
// FIFO semaphore. Forwards `init` untouched so React Query's AbortSignal survives.

const MAX_CONCURRENT = 6;
let active = 0;
const waiters: Array<() => void> = [];

/** Resolves true once a slot is held, or false if the caller cancelled while still in line. */
function acquire(signal?: AbortSignal | null): Promise<boolean> {
  if (active < MAX_CONCURRENT) {
    active++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      const place = waiters.indexOf(start);
      if (place === -1) return;
      waiters.splice(place, 1);
      resolve(false);
    };
    const start = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    };
    waiters.push(start);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function release(): void {
  active--;
  const next = waiters.shift();
  if (next) {
    active++;
    next();
  }
}

// Auth + realtime + storage must NEVER be throttled. Token refresh in
// particular has to win against a data-request burst — if it queues behind 6
// dashboard queries and stalls, the session can expire/break and the user gets
// bounced to login. Only /rest/v1 (PostgREST) data queries — the bursty ones —
// go through the semaphore.
function isThrottleable(input: RequestInfo | URL): boolean {
  let url = "";
  if (typeof input === "string") url = input;
  else if (input instanceof URL) url = input.href;
  else if (input instanceof Request) url = input.url;
  return url.includes("/rest/v1/");
}

export const boundedFetch: typeof fetch = async (input, init) => {
  // Auth/realtime/storage/functions bypass the cap entirely.
  if (!isThrottleable(input)) return fetch(input, init);
  // Already-aborted requests skip the queue entirely.
  const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
  if (signal?.aborted) return fetch(input, init);
  // Cancelled while in line: leave now instead of waiting for a slot, so a read
  // deadline still fires when six slow requests hold every slot. fetch() with an
  // aborted signal rejects with the usual AbortError and sends nothing.
  if (!(await acquire(signal))) return fetch(input, init);
  try {
    return await fetch(input, init);
  } finally {
    release();
  }
};
