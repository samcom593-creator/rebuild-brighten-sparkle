// login-guard: emails a 6-digit code when a workspace sign-in comes from a new device or a new region,
// and checks it. Until a session is verified, the PostgREST pre-request (galaxy_require_workspace) and
// the edge workspace gate refuse every workspace read. State lives in galaxy_operations.login_* tables;
// decisions are made by public.login_guard_begin / login_guard_verify (service role only).
//
// POST { action: "check" | "resend", device_id }  -> { status, challenge_id?, sent_to?, location_label? }
// POST { action: "verify", device_id, challenge_id, code } -> { status, attempts_left? }
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { Resend } from "https://esm.sh/resend@2.0.0";
import { BRAND_FROM } from "../_shared/email.ts";
import { gateResend } from "../_shared/resend-gate.ts";
import {
  clientIp, codeHash, describeDevice, deviceHash, locationFrom, maskEmail, networkKey, newSixDigitCode,
  normalizeCode, sessionIdFromJwt, signInCodeEmail, validDeviceId, type Located,
} from "../_shared/login-guard.ts";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const RESEND = Deno.env.get("RESEND_API_KEY") ?? "";

async function locate(ip: string, headers: Headers): Promise<Located> {
  const fromHeaders = locationFrom(headers.get("cf-ipcountry"), headers.get("cf-region-code"), headers.get("cf-ipcity"));
  if (fromHeaders && fromHeaders.key.includes("-")) return fromHeaders;
  if (ip !== "unknown") {
    const lookups: Array<[string, (j: Record<string, unknown>) => Located | null]> = [
      [`https://ipapi.co/${encodeURIComponent(ip)}/json/`,
        (j) => locationFrom(j.country_code as string, j.region_code as string, j.city as string)],
      [`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code,region_code,city`,
        (j) => (j.success === false ? null : locationFrom(j.country_code as string, j.region_code as string, j.city as string))],
    ];
    for (const [url, read] of lookups) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { "User-Agent": "galaxy-login-guard" } });
        if (!res.ok) continue;
        const found = read(await res.json());
        if (found) return found;
      // empty-catch-allow:geo-source-down (falls through to the next source, then the IP network)
      } catch { /* next source */ }
    }
  }
  return fromHeaders ?? { key: networkKey(ip), label: "Unknown location" };
}

async function sendCode(to: string, code: string, where: string, device: string): Promise<string> {
  if (!RESEND) throw new Error("RESEND_API_KEY is not set");
  const mail = signInCodeEmail(code, where, device);
  // Gated like every Resend send: addresses Resend already suppresses would not be delivered anyway.
  const resend = gateResend(new Resend(RESEND));
  const { data, error } = await resend.emails.send({
    from: BRAND_FROM, to: [to], subject: mail.subject, html: mail.html, text: mail.text,
    tags: [{ name: "source", value: "login-guard" }],
  });
  if (error || !data?.id) throw new Error(`The code email was not sent (${error?.message ?? "no id"})`);
  return data.id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("Use POST.", 405, "METHOD");
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === ANON) return errorResponse("Sign in to Galaxy.", 401, "AUTH_REQUIRED");

  const authClient = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { data: who, error: whoErr } = await authClient.auth.getUser(token);
  const user = who?.user;
  const sessionId = sessionIdFromJwt(token);
  if (whoErr || !user?.id || !sessionId) return errorResponse("Sign in to Galaxy.", 401, "AUTH_REQUIRED");

  let body: Record<string, unknown> = {};
  // empty-catch-allow:empty-body (an empty body means action=check; device_id is then refused below)
  try { body = await req.json(); } catch { /* empty */ }
  const action = String(body.action ?? "check");
  const deviceId = validDeviceId(body.device_id);
  if (!deviceId) return errorResponse("This browser could not be identified. Reload the page.", 400, "DEVICE_ID");

  const db = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  const devHash = await deviceHash(user.id, deviceId);

  if (action === "verify") {
    const code = normalizeCode(body.code);
    const challenge = String(body.challenge_id ?? "");
    if (!code || !/^[0-9a-f-]{36}$/i.test(challenge)) return jsonResponse({ status: "wrong_code", attempts_left: null });
    const { data, error } = await db.rpc("login_guard_verify", {
      p_user: user.id, p_session: sessionId, p_challenge: challenge, p_code_hash: await codeHash(user.id, sessionId, code),
    });
    if (error) return errorResponse("The code couldn't be checked. Try again.", 503, "VERIFY_UNAVAILABLE");
    return jsonResponse(data);
  }

  if (action !== "check" && action !== "resend") return errorResponse("Unknown action.", 400, "ACTION");
  const ip = clientIp(req.headers);
  const where = await locate(ip, req.headers);
  const userAgent = req.headers.get("user-agent") ?? "";
  const code = newSixDigitCode();
  const { data, error } = await db.rpc("login_guard_begin", {
    p_user: user.id, p_session: sessionId, p_device_hash: devHash, p_location: where.key,
    p_location_label: where.label, p_ip: ip, p_user_agent: userAgent,
    p_code_hash: await codeHash(user.id, sessionId, code), p_resend: action === "resend",
  });
  if (error || !data) return errorResponse("Galaxy couldn't check this sign-in. Try again.", 503, "CHECK_UNAVAILABLE");
  const result = data as Record<string, unknown>;
  if (result.status !== "code_required") return jsonResponse({ status: result.status, retry_after_seconds: result.retry_after_seconds });

  const email = user.email ?? "";
  if (result.send === true) {
    if (!email) return errorResponse("Your account has no email for a sign-in code. Message Sam.", 409, "NO_EMAIL");
    try {
      const id = await sendCode(email, code, where.label, describeDevice(userAgent));
      console.log("login-guard code sent", JSON.stringify({ challenge: result.challenge_id, resend_id: id, where: where.key }));
    } catch (e) {
      console.error("login-guard send failed", (e as Error).message);
      return errorResponse("The sign-in code email didn't send. Tap Resend in a minute.", 502, "SEND_FAILED",
        { challenge_id: result.challenge_id });
    }
  }
  return jsonResponse({
    status: "code_required",
    challenge_id: result.challenge_id,
    sent_to: email ? maskEmail(email) : null,
    location_label: result.location_label ?? where.label,
    expires_at: result.expires_at,
  });
});
