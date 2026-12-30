// A durable outbox for writes that must survive a dead network, a reload, or a
// closed laptop.
//
// WHY THIS EXISTS: an agent posts a deal from a phone in a parking lot, the
// request fails, and the deal is gone. The draft survived in localStorage but
// the SUBMIT did not, so the agent believes they posted and the ledger never
// sees it — the same shape as an agent showing zero production on the very
// screens used to judge them.
//
// REPLAY SAFETY IS NOT ASSUMED, IT IS REQUIRED. Retrying a write is only safe
// when the server can recognise the retry. `submit_apex_deal(p_idempotency_key
// uuid, ...)` was verified against the live database to take an idempotency key
// and to answer `already_recorded` rather than inserting a second row. So this
// queue REFUSES to accept an entry without an idempotency key rather than
// quietly enabling a double-post. If you add a new queued operation, give it a
// server-side idempotency key FIRST, or do not queue it.
//
// WHAT THIS DELIBERATELY DOES NOT DO: it never reports a queued write as a
// completed one. A queued deal is "waiting to send", never "saved". Calling a
// pending write a success is the exact failure this codebase has paid for
// repeatedly (465 fake-success InsuraCloud rows, 198 AgentLink zombie syncs).

const STORAGE_KEY = "apex.offline.outbox.v1";

/** Stop one wedged entry from growing without bound. Past this it is parked,
 *  still readable, never silently dropped. */
export const MAX_ATTEMPTS = 8;

/** Bound the outbox so a long offline stretch cannot fill the storage quota
 *  and take the rest of the app down with it. */
export const MAX_ENTRIES = 50;

/** Retry pacing. A transient failure (timeout, 5xx, dropped connection) waits
 *  30s before the next try and doubles per attempt, capped at 10 minutes.
 *  Immediate re-sends of the same key are what convoyed submit_apex_deal on
 *  2026-11-27: every retry queued behind the running attempt on that key's
 *  advisory lock and died at the 8s statement timeout, which fed another retry. */
export const FIRST_RETRY_DELAY_MS = 30_000;
export const MAX_RETRY_DELAY_MS = 600_000;
/** How long to wait before asking again when the server says another attempt
 *  for this key is still running. Not a failure, so it burns no attempt. */
export const IN_PROGRESS_RETRY_MS = 15_000;
/** The outbox is shared by every tab of this browser (localStorage), and each
 *  tab runs its own flush timer. A send holds a lease on its entry for this long
 *  so a second tab does not fire the same key while the first is still waiting
 *  on the server; sized just past the 120s PostgREST statement timeout measured
 *  on 2026-11-27, after which the first attempt is dead either way. */
export const SEND_LEASE_MS = 130_000;

export function backoffMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(FIRST_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS);
}

// Keys with a request in flight IN THIS TAB. The dialog and the outbox flusher
// both register here, so a Post click, a timer flush and a "Sync now" can never
// send the same submission twice at once. Other tabs are paced by nextAttemptAt
// in storage; the server's own idempotency lock is the last line.
const inFlight = new Set<string>();
const flightKey = (ownerUserId: string, idempotencyKey: string) => `${ownerUserId}:${idempotencyKey}`;

export function isInFlight(ownerUserId: string, idempotencyKey: string): boolean {
  return inFlight.has(flightKey(ownerUserId, idempotencyKey));
}

/** Returns the release function. Always call it in a finally. */
export function markInFlight(ownerUserId: string, idempotencyKey: string): () => void {
  const key = flightKey(ownerUserId, idempotencyKey);
  inFlight.add(key);
  return () => { inFlight.delete(key); };
}

/** Operations allowed in the outbox. Each one MUST be idempotent server-side. */
export type QueuedKind = "submit_apex_deal";

export type QueuedEntry = {
  /** Local row id — not the server's. */
  id: string;
  /** Prevents one signed-in user from replaying another user's device-local
   * outbox after an account switch on a shared browser. */
  ownerUserId: string;
  kind: QueuedKind;
  /** The server-side idempotency key. Replaying with the same key is what makes
   *  this queue safe; without it we would be inventing duplicate production. */
  idempotencyKey: string;
  args: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  /** Earliest time the next attempt may be sent (ISO). Absent or null = now. */
  nextAttemptAt?: string | null;
  /** While set and in the future, some tab is sending this entry right now. */
  leaseUntil?: string | null;
  /** A human label so the UI can say WHICH deal is waiting, not just "1 item". */
  label: string;
};

export type FlushOutcome = {
  sent: number;
  failed: number;
  /** Entries this pass did not send on purpose: in flight elsewhere, still inside
   *  their backoff, or told by the server to ask again later. Not failures. */
  deferred: number;
  remaining: number;
  /** True only when there was nothing to do. Distinguished from "tried and all
   *  failed" so a caller can never render an empty queue as a successful send. */
  idle: boolean;
};

type Listener = (entries: QueuedEntry[]) => void;

const listeners = new Set<Listener>();

function hasStorage(): boolean {
  try {
    return typeof window !== "undefined" && !!window.localStorage;
  } catch (error) {
    // Private-mode Safari throws on property access. Report it as absent
    // rather than crashing the caller.
    void error;
    return false;
  }
}

export function readQueue(): QueuedEntry[] {
  if (!hasStorage()) return [];
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    void error;
    return [];
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // A corrupt or half-written row must not take the whole outbox with it.
    return parsed.filter((row): row is QueuedEntry => {
      if (!row || typeof row !== "object") return false;
      const candidate = row as Partial<QueuedEntry>;
      return (
        typeof candidate.id === "string" &&
        typeof candidate.ownerUserId === "string" &&
        candidate.ownerUserId.length > 0 &&
        typeof candidate.idempotencyKey === "string" &&
        candidate.idempotencyKey.length > 0 &&
        typeof candidate.kind === "string" &&
        !!candidate.args
      );
    });
  } catch (error) {
    void error;
    return [];
  }
}

function writeQueue(entries: QueuedEntry[]): boolean {
  if (!hasStorage()) return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch (error) {
    // Quota exceeded, or storage disabled. The caller must be told the write
    // did NOT persist so it can refuse to promise the user a retry.
    void error;
    return false;
  }
  for (const listener of listeners) listener(entries);
  return true;
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  listener(readQueue());
  return () => {
    listeners.delete(listener);
  };
}

export function queueSize(): number {
  return readQueue().length;
}

export function readQueueForUser(ownerUserId: string): QueuedEntry[] {
  return readQueue().filter((entry) => entry.ownerUserId === ownerUserId);
}

/** True when the browser believes it is offline. `navigator.onLine` only ever
 *  proves the NEGATIVE reliably — online can still mean a captive portal — so
 *  this is used to decide when to queue, never to declare a send succeeded. */
export function isOffline(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.onLine === false;
}

/**
 * Did this failure happen because the write never reached the server?
 *
 * This is the ONLY question that decides whether a failed write is safe to
 * queue. A transport failure means the server never judged the request, so a
 * retry is honest. A server-side rejection ("premium is required") means the
 * server DID judge it, and retrying the identical payload forever is a queue
 * that never drains.
 *
 * Deliberately conservative: anything not recognised as transport is treated as
 * a real server answer and is NOT queued. Wrongly queueing shows the agent a
 * pending deal that can never send; wrongly not queueing shows them the true
 * error they can act on. The second failure is the cheaper one.
 */
export function isTransportError(error: unknown): boolean {
  if (isOffline()) return true;
  // A gateway or statement timeout is a request the server never finished
  // judging: PostgREST maps Postgres 57014 (statement_timeout) to HTTP 504, and
  // the message that comes back is often empty.
  const shaped = (error && typeof error === "object" ? error : {}) as { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = typeof shaped.status === "number" ? shaped.status : typeof shaped.statusCode === "number" ? shaped.statusCode : null;
  if (status !== null && [408, 425, 429, 502, 503, 504].includes(status)) return true;
  // 57014 statement_timeout; 55P03 lock_not_available (the server's lock_timeout
  // fired before it could even look at the submission). Neither judged the write.
  if (["57014", "55P03"].includes(String(shaped.code ?? ""))) return true;
  const message = (
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error && typeof error === "object" && "message" in error
          ? String((error as { message?: unknown }).message ?? "")
          : ""
  ).toLowerCase();
  if (!message) return false;
  return (
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("err_internet_disconnected") ||
    message.includes("err_network") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("connection")
  );
}

/**
 * Did the server read this deal and say no for a reason a resend cannot change?
 *
 * 2026-12-29: a saved deal whose policy number was already on the book was sent
 * 8 times over 40 minutes, because every refusal was treated as a dropped
 * connection. These codes are raised by submit_apex_deal and the guards on
 * deals: a bad field (22xxx), a duplicate or broken rule (23xxx), a raised
 * refusal (P0001), and "not allowed" (42501). 42501 counts only on a 403: on a
 * 401 the sign-in had lapsed, and the same deal can post after a fresh one.
 */
export function isFinalRefusal(code: unknown, status?: unknown): boolean {
  const value = String(code ?? "");
  if (value === "42501") return status === 403;
  return value === "P0001" || /^2[23][0-9A-Z]{3}$/.test(value);
}

export type EnqueueResult =
  | { ok: true; entry: QueuedEntry }
  | { ok: false; reason: "no-idempotency-key" | "queue-full" | "storage-unavailable" };

export function enqueue(input: {
  ownerUserId: string;
  kind: QueuedKind;
  idempotencyKey: string;
  args: Record<string, unknown>;
  label: string;
  /** Epoch ms before which the outbox must not try this entry. Set it when the
   *  write that is being queued may still be running on the server. */
  firstAttemptAt?: number | null;
}): EnqueueResult {
  const nextAttemptAt = typeof input.firstAttemptAt === "number" ? new Date(input.firstAttemptAt).toISOString() : null;
  // The invariant that makes replay safe. Refuse rather than risk a duplicate
  // policy landing in the book commissions are computed from.
  if (!input.ownerUserId || !input.idempotencyKey || !input.idempotencyKey.trim()) {
    return { ok: false, reason: "no-idempotency-key" };
  }
  const current = readQueue();

  // Same idempotency key already waiting: this is a re-submit of the same deal,
  // not a second deal. Refresh it in place instead of stacking copies.
  const existing = current.find(
    (row) => row.ownerUserId === input.ownerUserId && row.idempotencyKey === input.idempotencyKey,
  );
  if (existing) {
    const updated = current.map((row) =>
      row.ownerUserId === input.ownerUserId && row.idempotencyKey === input.idempotencyKey
        ? { ...row, args: input.args, label: input.label, lastError: null, nextAttemptAt }
        : row,
    );
    if (!writeQueue(updated)) return { ok: false, reason: "storage-unavailable" };
    return {
      ok: true,
      entry: updated.find(
        (row) => row.ownerUserId === input.ownerUserId && row.idempotencyKey === input.idempotencyKey,
      ) as QueuedEntry,
    };
  }

  if (current.length >= MAX_ENTRIES) return { ok: false, reason: "queue-full" };

  const entry: QueuedEntry = {
    id: `q_${input.ownerUserId}_${input.idempotencyKey}`,
    ownerUserId: input.ownerUserId,
    kind: input.kind,
    idempotencyKey: input.idempotencyKey,
    args: input.args,
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
    nextAttemptAt,
    leaseUntil: null,
    label: input.label,
  };
  if (!writeQueue([...current, entry])) return { ok: false, reason: "storage-unavailable" };
  return { ok: true, entry };
}

export function removeEntry(id: string): void {
  writeQueue(readQueue().filter((row) => row.id !== id));
}

export function clearQueue(): void {
  writeQueue([]);
}

/** An entry that has burned through MAX_ATTEMPTS is parked, not deleted. It
 *  still shows in the UI so a stuck deal is visible instead of vanishing. */
export function isParked(entry: QueuedEntry): boolean {
  return entry.attempts >= MAX_ATTEMPTS;
}

/** Call only after the server returns a real deal receipt for this exact key. */
export function removeQueuedDealAfterReceipt(ownerUserId: string, idempotencyKey: string): void {
  writeQueue(readQueue().filter(row => row.ownerUserId !== ownerUserId || row.idempotencyKey !== idempotencyKey));
}

/** A deliberate user retry, after review or correction; never another account. */
export function retryParkedDeals(ownerUserId: string): void {
  writeQueue(readQueue().map(row => row.ownerUserId === ownerUserId && isParked(row)
    ? { ...row, attempts: 0, lastError: null, nextAttemptAt: null } : row));
}

/** `retryAfterMs`: the server is still working on an earlier attempt for this
 *  key. Not a failure and not a burned attempt; ask again after that pause. */
export type SendResult = { ok: true } | { ok: false; error: string; permanent?: boolean; retryAfterMs?: number };

export type FlushOptions = {
  /** A deliberate "Sync now": still never sends a key that is in flight, but
   *  does not wait out a backoff. */
  ignoreBackoff?: boolean;
  /** Clock, injectable for tests. */
  now?: () => number;
};

export function isDue(entry: QueuedEntry, now: number): boolean {
  if (!entry.nextAttemptAt) return true;
  const at = Date.parse(entry.nextAttemptAt);
  return Number.isNaN(at) || at <= now;
}

/** True while another tab's send of this entry may still be running. */
export function isLeased(entry: QueuedEntry, now: number): boolean {
  if (!entry.leaseUntil) return false;
  const until = Date.parse(entry.leaseUntil);
  return !Number.isNaN(until) && until > now;
}

/**
 * Drain the outbox through `send`. Entries are removed ONLY on a definite
 * success, or on a definite permanent rejection (which the server has already
 * judged — e.g. validation the retry can never satisfy). Anything ambiguous
 * stays queued, because dropping a write we cannot prove landed is the same
 * lie as recording one that never did.
 */
export async function flushQueue(
  send: (entry: QueuedEntry) => Promise<SendResult>,
  ownerUserId?: string,
  options: FlushOptions = {},
): Promise<FlushOutcome> {
  const now = options.now ?? Date.now;
  const belongsToUser = (row: QueuedEntry) => !ownerUserId || row.ownerUserId === ownerUserId;
  const pending = readQueue().filter((row) => belongsToUser(row) && !isParked(row));
  // A lease is never overridden, not even by "Sync now": it means a send is out.
  const due = pending.filter((row) =>
    !isInFlight(row.ownerUserId, row.idempotencyKey) && !isLeased(row, now()) && (options.ignoreBackoff || isDue(row, now())));
  let deferred = pending.length - due.length;
  if (due.length === 0) {
    return { sent: 0, failed: 0, deferred, remaining: readQueue().filter(belongsToUser).length, idle: deferred === 0 };
  }

  let sent = 0;
  let failed = 0;

  for (const entry of due) {
    // Re-read each iteration: a concurrent tab may have drained this already.
    const live = readQueue().find((row) => row.id === entry.id);
    if (!live) continue;
    // A Post click may have started this key while the loop was awaiting another.
    if (isInFlight(live.ownerUserId, live.idempotencyKey)) { deferred += 1; continue; }

    const release = markInFlight(live.ownerUserId, live.idempotencyKey);
    // Written to storage BEFORE the send so every other tab sees it at once.
    const leaseUntil = new Date(now() + SEND_LEASE_MS).toISOString();
    writeQueue(readQueue().map((row) => (row.id === live.id ? { ...row, leaseUntil } : row)));
    let result: SendResult;
    try {
      result = await send(live);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      release();
    }

    if (result.ok === true) {
      removeEntry(live.id);
      sent += 1;
      continue;
    }

    if (result.permanent) {
      // The server has definitively refused it. Park it at the attempt ceiling
      // so it stops retrying but stays visible for a human.
      failed += 1;
      writeQueue(
        readQueue().map((row) =>
          row.id === live.id ? { ...row, attempts: MAX_ATTEMPTS, lastError: result.error, nextAttemptAt: null, leaseUntil: null } : row,
        ),
      );
      continue;
    }

    if (typeof result.retryAfterMs === "number") {
      // The server is still working on an earlier attempt for this key. Asking
      // again right away is what built the convoy; wait, and keep the attempt.
      deferred += 1;
      const retryAt = new Date(now() + result.retryAfterMs).toISOString();
      writeQueue(
        readQueue().map((row) =>
          row.id === live.id ? { ...row, lastError: result.error, nextAttemptAt: retryAt, leaseUntil: null } : row,
        ),
      );
      continue;
    }

    failed += 1;
    writeQueue(
      readQueue().map((row) => {
        if (row.id !== live.id) return row;
        const attempts = row.attempts + 1;
        return { ...row, attempts, lastError: result.error, nextAttemptAt: new Date(now() + backoffMs(attempts)).toISOString(), leaseUntil: null };
      }),
    );
  }

  return { sent, failed, deferred, remaining: readQueue().filter(belongsToUser).length, idle: false };
}
