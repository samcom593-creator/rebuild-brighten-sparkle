// Google access tokens live one hour. On 2026-12-24 a row was saved with an expiry 10 days
// out while the token was already dead (401), so every reader trusted it and nothing refreshed.
// A saved date further out than an hour is a bad write, never a longer-lived token.
export const GOOGLE_TOKEN_MAX_S = 3600;
const MIN_LEFT_S = 120;
const CLOCK_SLACK_S = 100;

/** True only when the saved expiry is believable and at least two minutes away. */
export function googleTokenFresh(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const left = (new Date(expiresAt).getTime() - now) / 1000;
  return left > MIN_LEFT_S && left <= GOOGLE_TOKEN_MAX_S + CLOCK_SLACK_S; // NaN compares false
}

/** The expiry to save, never more than an hour out whatever expires_in claims. */
export function googleTokenExpiry(expiresIn: unknown, now = Date.now()): string {
  const s = Number(expiresIn);
  const safe = Number.isFinite(s) && s > 0 ? Math.min(s, GOOGLE_TOKEN_MAX_S) : GOOGLE_TOKEN_MAX_S;
  return new Date(now + safe * 1000).toISOString();
}
