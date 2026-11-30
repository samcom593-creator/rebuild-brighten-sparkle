// Supabase ages server-stamped JWTs using the browser clock. A fast clock can
// make every new token look expired and cause a refresh storm on ordinary reads.
const NEAR_EXPIRY_SECONDS = 15 * 60;
const CLOCK_CACHE_MS = 5 * 60_000;

function readSession(value: string): { access_token: string; expires_at: number; expires_in?: number } | null {
  try {
    const session = JSON.parse(value);
    return typeof session?.access_token === "string" && Number.isFinite(session.expires_at)
      ? session
      : null;
  } catch {
    // empty-catch-allow:invalid-session-json — leave invalid storage to Supabase.
    return null;
  }
}

function signedExpiry(accessToken: string): number | null {
  try {
    const payload = accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload));
    return Number.isFinite(exp) ? exp : null;
  } catch {
    // empty-catch-allow:invalid-jwt-payload — only the SDK and backend validate tokens.
    return null;
  }
}

export function sessionStorageForAuth(storage: Storage, key: string) {
  let clock: { checkedAt: number; serverAt: number | null } | undefined;
  let pending: Promise<void> | undefined;

  async function readServerSeconds() {
    if (!clock || performance.now() - clock.checkedAt >= CLOCK_CACHE_MS) {
      pending ??= (async () => {
        let serverAt: number | null = null;
        try {
          // Same-origin Date is readable in the browser. This file is already
          // deployed with the app and Vercel stamps Date on each response.
          const response = await fetch("/version.json", {
            method: "HEAD",
            cache: "no-store",
            signal: AbortSignal.timeout(2500),
          });
          const date = Date.parse(response.headers.get("date") ?? "");
          if (response.ok && Number.isFinite(date)) serverAt = date;
        } catch { // empty-catch-allow:session-clock-network-fallback — use the SDK clock offline.
        }
        clock = { checkedAt: performance.now(), serverAt };
      })().finally(() => { pending = undefined; });
      await pending;
    }
    if (clock?.serverAt == null) return null;
    // Use elapsed monotonic time so a mid-session Windows clock correction
    // doesn't move our estimate of the time on the server.
    return (clock.serverAt + performance.now() - clock.checkedAt) / 1000;
  }

  return {
    async getItem(storageKey: string) {
      const value = storage.getItem(storageKey);
      if (storageKey !== key || value === null) return value;
      const session = readSession(value);
      if (!session) return value;
      const localSeconds = Date.now() / 1000;
      const localRemaining = session.expires_at - localSeconds;
      // A slow device can see a session as valid for longer than the server
      // issued it for. Check that case before it starts sending expired JWTs.
      const exceedsLifetime = typeof session.expires_in === "number" && localRemaining > session.expires_in + 120;
      if (!clock && !exceedsLifetime && localRemaining > NEAR_EXPIRY_SECONDS) return value;

      const serverSeconds = await readServerSeconds();
      // A different tab can sign out or replace the session during the request.
      const latest = storage.getItem(storageKey);
      const current = latest === value ? session : latest === null ? null : readSession(latest);
      const now = Date.now() / 1000;
      if (!current || serverSeconds == null || Math.abs(now - serverSeconds) < 5) return latest;

      // Translate just the SDK's expiry scheduling. The signed JWT is untouched
      // and the server still enforces the real expiry.
      return JSON.stringify({ ...current, expires_at: Math.floor(now + current.expires_at - serverSeconds) });
    },
    setItem(storageKey: string, value: string) {
      if (storageKey === key) {
        const session = readSession(value);
        const exp = session && signedExpiry(session.access_token);
        // SDK user updates can save a session loaded above. Keep persisted
        // expiry in server time, including across tabs and after clock sync.
        if (session && exp !== null && session.expires_at !== exp) {
          value = JSON.stringify({ ...session, expires_at: exp });
        }
      }
      storage.setItem(storageKey, value);
    },
    removeItem(storageKey: string) {
      storage.removeItem(storageKey);
    },
  };
}
