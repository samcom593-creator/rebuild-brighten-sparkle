// Sign-in code (lockdown 2026-12-08). A workspace sign-in from a new device or a new region must enter the
// 6-digit code emailed to the account before any workspace data opens. The server is the lock
// (galaxy_require_workspace refuses unverified sessions); this module only drives the screen.

const DEVICE_KEY = "galaxy.device.v1";

export type SignInCheck =
  | { status: "verified" | "not_required" }
  | { status: "code_required"; challengeId: string; sentTo: string | null; locationLabel: string | null }
  | { status: "rate_limited"; retryAfterSeconds: number };

export type SignInVerify =
  | { status: "verified" }
  | { status: "wrong_code"; attemptsLeft: number | null }
  | { status: "expired" };

export class SignInCodeError extends Error {
  constructor(message: string, readonly code: string | null = null) {
    super(message);
    this.name = "SignInCodeError";
  }
}

/** One random id per browser profile. Clearing site data makes it a new device. */
export function deviceId(storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()): string {
  const existing = storage?.getItem(DEVICE_KEY);
  if (existing && /^[A-Za-z0-9-]{16,64}$/.test(existing)) return existing;
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  // empty-catch-allow:private-mode-storage (a fresh id each visit only means a code each sign-in)
  try { storage?.setItem(DEVICE_KEY, id); } catch { /* private mode */ }
  return id;
}

function safeStorage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  // Loaded on demand: this module is reachable from the protected-route graph, not the cold landing.
  const { supabase } = await import("@/integrations/supabase/client");
  const result = await supabase.functions.invoke("login-guard", { body: { ...body, device_id: deviceId() } });
  if (!result || (result.error == null && result.data == null)) throw new SignInCodeError("Galaxy couldn't check this sign-in.");
  if (result.error) {
    let message = "Galaxy couldn't check this sign-in. Try again.";
    let code: string | null = null;
    try {
      const ctx = (result.error as { context?: Response }).context;
      const parsed = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
      if (parsed?.error?.message) message = parsed.error.message;
      code = parsed?.error?.code ?? null;
    // empty-catch-allow:error-body-unreadable (the generic message is still thrown)
    } catch { /* keep the generic message */ }
    throw new SignInCodeError(message, code);
  }
  return result.data as Record<string, unknown>;
}

export function readCheck(data: Record<string, unknown>): SignInCheck {
  if (data.status === "verified" || data.status === "not_required") return { status: data.status };
  if (data.status === "rate_limited") return { status: "rate_limited", retryAfterSeconds: Number(data.retry_after_seconds ?? 900) };
  if (data.status === "code_required" && typeof data.challenge_id === "string") {
    return {
      status: "code_required",
      challengeId: data.challenge_id,
      sentTo: typeof data.sent_to === "string" ? data.sent_to : null,
      locationLabel: typeof data.location_label === "string" ? data.location_label : null,
    };
  }
  throw new SignInCodeError("Galaxy couldn't check this sign-in.");
}

export async function checkSignIn(): Promise<SignInCheck> {
  return readCheck(await call({ action: "check" }));
}

export async function resendSignInCode(): Promise<SignInCheck> {
  return readCheck(await call({ action: "resend" }));
}

export async function verifySignInCode(challengeId: string, code: string): Promise<SignInVerify> {
  const data = await call({ action: "verify", challenge_id: challengeId, code });
  if (data.status === "verified") return { status: "verified" };
  if (data.status === "wrong_code") return { status: "wrong_code", attemptsLeft: typeof data.attempts_left === "number" ? data.attempts_left : null };
  return { status: "expired" };
}
