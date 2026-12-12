import { workspaceDenial } from "./workspace-access.ts";
// Credential gate for the send-* wrappers that take a recipient off the
// REQUEST BODY.
//
// send-email and send-bulk-email both forward body.to / body.recipients[]
// straight into _shared/email.ts#sendEmail, which sends from Sam's verified
// Resend domain. Anything that reaches those handlers can therefore mail any
// address on earth as Apex. Until MP-446 neither read a credential at all:
// a bare POST with no Authorization header reached the handler (proven by the
// 400 it returned from its own body validation, not by sending mail).
//
// The gateway cannot be the gate. config.toml sets verify_jwt = false on
// these, and flipping it to true would not close the hole anyway: MP-443
// measured that the gateway ACCEPTS the public anon key, which ships inside
// the browser bundle. So the check has to live in the function, and it has to
// reject the anon key explicitly.
//
// Accepts exactly the two callers that exist today, and nothing else:
//   1. the service role key   -- pg_net triggers (reapply_doors_open,
//      hiring_pipeline_v2, apex_automation_v10) and function-to-function
//      calls (siri-command) send `Authorization: Bearer <service_role_key>`;
//      supabase-js 2.111.0+ functions.invoke() sends an sb_secret_ key as
//      `apikey` only (see presentsServiceKey in send-floor.ts).
//   2. a signed-in admin/manager JWT -- BulkComposeDrawer in the admin UI
//      calls supabase.functions.invoke(), which attaches the user's JWT.
//
// Shape follows apex-outbox-dispatcher/index.ts:63-73, the repo's existing
// dual-accept gate, so there is one pattern here and not two.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { presentsServiceKey, safeEqual, STAFF_ROLES, staffOrAgentVerdict, staffVerdict } from "./send-floor.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY     = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const SENDER_ROLES = new Set(["admin", "manager"]);

// MP-457. The admin/manager floor above is right for the send-* wrappers, which
// mail a recipient the CALLER names. It is wrong for a wrapper whose recipient
// is derived from a row and can only ever be that row's owner: there the floor
// has to be the union of roles that legitimately reach the button, and when
// that union is "every signed-in user" a role check buys nothing over
// authentication while locking real people out. Measured for
// send-course-enrollment-email: its UI callers sit on CourseProgress
// (App.tsx:480,494 -> admin + managers + va_manager/va/recruiter) and on
// CallCenter (App.tsx:641 -> a bare ProtectedRoute, any signed-in user).
// Applying SENDER_ROLES there would have been a silent disable dressed as a
// fix. So the floor is a PARAMETER and the caller states which one it wants;
// the default is unchanged, so send-email and send-bulk-email -- the only two
// importers, both calling requireSendAuth(req) with one argument -- keep the
// exact behaviour they were proven with. (applicant-magic-link only CITES this
// file in a comment; it does not import it. Checked rather than assumed off a
// grep for the filename.)
//
// PL-WIB-COURSE-ENROLL-FLOOR (2026-10-09). "any_authenticated" turned out to
// admit strangers: GoTrue signup is open, handle_new_user gives every signup
// the 'agent' role, and the "view agents for leaderboard" policy lets any
// signed-in account read every agents.id. So a free signup could fire the
// course email at every agent, CC Sam and each manager, minting a magic link
// per call. Every real caller is either staff or has an agents row: CallCenter
// loads nothing for a non-admin without one (CallCenter.tsx:129), and
// CourseProgress is staff-only. "staff_or_agent" admits exactly that; the
// 'agent' ROLE alone is not enough because every signup holds it.
//
// PL-WIB-STAFF-PAGE-SENDERS (2026-10-14). "staff" is STAFF_ROLES with no
// agents-row fallback, for senders whose only buttons sit on staff pages
// (/dashboard/recruiting, /admin/unlicensed-all). admin_or_manager would lock
// out va_manager/va/recruiter, who hold those pages; staff_or_agent would
// admit every agent to a button no agent can see.
export type SenderFloor = "admin_or_manager" | "staff" | "staff_or_agent" | "any_authenticated";

export interface SendAuthOptions {
  /** Defaults to "admin_or_manager" — the pre-MP-457 behaviour. */
  floor?: SenderFloor;
}

export interface SendAuthResult {
  ok: boolean;
  status: number;
  error?: string;
  /** "service" for internal callers, "user:<uuid>" for a signed-in admin. */
  caller?: string;
}

export async function requireSendAuth(
  req: Request,
  opts: SendAuthOptions = {},
): Promise<SendAuthResult> {
  const floor: SenderFloor = opts.floor ?? "admin_or_manager";
  const raw = req.headers.get("authorization") ?? "";
  const token = raw.replace(/^Bearer\s+/i, "").trim();

  // Internal path, before the empty-token refusal: a supabase-js 2.111.0+
  // service client sends no Authorization header at all, only apikey.
  // Constant-time compare so the key is not discoverable by timing a few
  // thousand probes against a public endpoint.
  if (presentsServiceKey(req.headers, SERVICE_KEY)) {
    return { ok: true, status: 200, caller: "service" };
  }

  if (!token) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // The anon key is a validly signed JWT that anyone can read out of the
  // deployed bundle. getUser() should reject it for want of a sub claim, but
  // this endpoint is too expensive to leave that to a library detail.
  if (ANON_KEY && safeEqual(token, ANON_KEY)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  if (!SUPABASE_URL || !SERVICE_KEY) {
    // Never fail OPEN on a misconfigured environment.
    return { ok: false, status: 503, error: "sender auth unavailable" };
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user?.id) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  const denied = await workspaceDenial(req);
  if (denied) return { ok: false, status: denied.status, error: "Workspace access is required." };

  // A valid user token has already been proven above. Under "any_authenticated"
  // that IS the floor, and the role read is skipped rather than run and
  // ignored — a query whose result cannot change the verdict is a query that
  // will one day be believed.
  if (floor === "any_authenticated") {
    return { ok: true, status: 200, caller: `user:${data.user.id}` };
  }

  if (floor === "staff") {
    const { data: staffRoles, error: rolesError } = await sb
      .from("user_roles")
      .select("role")
      .eq("user_id", data.user.id);
    const verdict = staffVerdict(staffRoles, rolesError);
    return verdict.ok ? { ...verdict, caller: `user:${data.user.id}` } : verdict;
  }

  if (floor === "staff_or_agent") {
    const { data: staffRoles, error: rolesError } = await sb
      .from("user_roles")
      .select("role")
      .eq("user_id", data.user.id);
    // The agents read only runs when the roles did not already decide it.
    const decidedByRole = !rolesError &&
      (staffRoles ?? []).some((r: { role: unknown }) => STAFF_ROLES.has(String(r.role)));
    const agentRead = rolesError || decidedByRole
      ? { data: null, error: null }
      : await sb.from("agents").select("id").eq("user_id", data.user.id).limit(1);
    const verdict = staffOrAgentVerdict(staffRoles, rolesError, agentRead.data, agentRead.error);
    return verdict.ok ? { ...verdict, caller: `user:${data.user.id}` } : verdict;
  }

  const { data: roles } = await sb
    .from("user_roles")
    .select("role")
    .eq("user_id", data.user.id);

  const hasSenderRole = (roles ?? []).some((r: { role: unknown }) =>
    SENDER_ROLES.has(String(r.role))
  );
  if (!hasSenderRole) {
    return { ok: false, status: 403, error: "forbidden: sending requires admin or manager" };
  }

  return { ok: true, status: 200, caller: `user:${data.user.id}` };
}
