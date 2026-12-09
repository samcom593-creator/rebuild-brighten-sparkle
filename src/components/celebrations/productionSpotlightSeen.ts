// The primary and backup feeds share one daily viewing record per account.
const lastDayByUser = new Map<string, string>();
const storageKey = (userId: string) => `galaxy.production-leaderboard-intro:${userId}`;

/** The sign-in this browser is using, read from its own access token. */
function browserSessionId(accessToken: string | null | undefined) {
  try {
    const body = accessToken?.split(".")[1];
    if (!body) return null;
    const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) as { session_id?: unknown };
    return typeof claims.session_id === "string" && claims.session_id ? claims.session_id : null;
  } catch { return null; }
}

/**
 * One showing per business day for each sign-in on THIS browser.
 * Until 2026-12-09 this used the account's last sign-in time. That time moves whenever anything signs in on the
 * account anywhere (another device, a check script), and every move replayed the board on the next page load.
 */
export function productionIntroVisit(today: string, accessToken: string | null | undefined) {
  return today + ":" + (browserSessionId(accessToken) ?? "current");
}

// Sam 2026-12-09 ("it keeps popping up the leader board"): once a day on this browser, whatever the sign-in.
// Agents sign in up to 8 times a day, and each new sign-in replayed the whole board. Any showing today counts.
const dayOf = (visit: string) => visit.slice(0, 11); // "YYYY-MM-DD:"

export function hasSeenProductionIntro(userId: string, visit: string) {
  const day = dayOf(visit);
  if (lastDayByUser.get(userId)?.startsWith(day)) return true;
  try {
    const stored = localStorage.getItem(storageKey(userId));
    return !!stored && stored.startsWith(day);
  } catch { return false; }
}

export function rememberProductionIntro(userId: string, visit: string) {
  lastDayByUser.set(userId, visit);
  try { localStorage.setItem(storageKey(userId), visit); }
  catch { /* empty-catch-allow:spotlight-storage — the tab still remembers the account and day */ }
}
