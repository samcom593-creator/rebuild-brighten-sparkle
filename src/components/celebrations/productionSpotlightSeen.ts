// The primary and backup feeds share one daily viewing record per account.
const lastDayByUser = new Map<string, string>();
const storageKey = (userId: string) => `galaxy.production-leaderboard-intro:${userId}`;

export function hasSeenProductionIntro(userId: string, day: string) {
  if (lastDayByUser.get(userId) === day) return true;
  try { return localStorage.getItem(storageKey(userId)) === day; } catch { return false; }
}

export function rememberProductionIntro(userId: string, day: string) {
  lastDayByUser.set(userId, day);
  try { localStorage.setItem(storageKey(userId), day); }
  catch { /* empty-catch-allow:spotlight-storage — the tab still remembers the account and day */ }
}
