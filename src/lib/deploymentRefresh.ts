type RefreshRequest = {
  prepare?: () => Promise<unknown>;
  reload: () => void;
  priority?: number;
};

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
    if (request.prepare) await Promise.allSettled([request.prepare()]);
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
