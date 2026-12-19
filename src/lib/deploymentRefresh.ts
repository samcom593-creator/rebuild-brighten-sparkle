type RefreshRequest = {
  prepare?: () => Promise<unknown>;
  reload: () => void;
  priority?: number;
};

/**
 * How long cache clean-up may hold up a reload. In WebKit standalone apps
 * navigator.serviceWorker.getRegistrations() and caches.keys() can hang.
 * Before this cap one hung prepare left `applying` true forever, and every
 * later reload request (version heal, new worker, chunk recovery) returned
 * early. error_logs (2026-12-18/19) show one Safari user on a stale build
 * for about 7 hours with no recovery reload ever reaching the network.
 */
export const PREPARE_TIMEOUT_MS = 1500;

/** Resolves once `work` settles or `ms` passes, whichever is first. Never rejects. */
export function settleWithin(work: () => Promise<unknown>, ms = PREPARE_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  const settled = Promise.allSettled([Promise.resolve().then(work)]).then(() => undefined);
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}

let pending: RefreshRequest | null = null;
let applying = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let submissions = 0;
const checks = new Set<() => boolean>();

export function blockDeploymentRefreshWhile(check: () => boolean) {
  checks.add(check);
  return () => { checks.delete(check); };
}

export function holdDeploymentSubmission() {
  submissions += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // Let the form finish consuming the response and committing its own state.
    setTimeout(() => { submissions -= 1; }, 250);
  };
}

export function deploymentRefreshBlocked(): boolean {
  return submissions > 0 || [...checks].some((check) => check());
}

function schedule(delay = 0) {
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    void applyPendingRefresh();
  }, delay);
}

async function applyPendingRefresh() {
  if (applying || !pending) return;
  if (deploymentRefreshBlocked()) {
    schedule(1000);
    return;
  }
  const request = pending;
  pending = null;
  applying = true;
  try {
    if (request.prepare) await settleWithin(request.prepare);
    // A user can edit or submit while caches are being prepared.
    if (deploymentRefreshBlocked()) {
      pending ??= { ...request, prepare: undefined };
      schedule(1000);
      return;
    }
    if (!pending || (pending.priority ?? 0) <= (request.priority ?? 0)) {
      pending = null;
      request.reload();
    }
  } finally {
    applying = false;
    if (pending) schedule();
  }
}

export function requestDeploymentRefresh(request: RefreshRequest) {
  if (!pending || (request.priority ?? 0) >= (pending.priority ?? 0)) pending = request;
  schedule();
}
