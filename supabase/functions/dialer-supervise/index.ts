// Galaxy Dialer live floor (Sam, 2026-12-11): the owner, and every upline for their own downline, can listen to a live
// call, talk into it, take it over (their phone joins, the agent steps off) or hand it to another rep.
//
// The browser never holds the dialer's API login: it asks this function, which checks the caller may supervise the seat
// (galaxy_dialer_can_supervise, run as the caller) and then gives the order with the API user.
//   phone         the caller's own listen phone (made on the dialer the first time; ext + sign-in for the browser)
//   listen/talk   the dialer rings the caller's listen phone into the seat's call (blind_monitor MONITOR / BARGE)
//   take_over     the dialer rings the caller's listen phone into the call as a three-way (DIAL_WITH_CUSTOMER)
//   ring_rep      the same, to a rep's cell on file
//   remove_agent  the agent steps off; the caller stays with whoever was brought in (LEAVE_3WAY_CALL)
//   drop_rep      hang up whoever was brought in; the agent keeps the caller (HANGUP_XFER)
// Proven on the live dialer 2026-12-11 with the pool test seat and a public time line: listen-in audio reached the
// browser phone; take over rang it in, the agent stepped off and the caller stayed on with the watcher.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import { corsHeaders, errorResponse, jsonResponse } from "../_shared/cors.ts";
import { nanpTenDigits } from "../_shared/nanp-phone.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const API_USER = Deno.env.get("GALAXY_DIALER_API_USER") ?? "";
const API_PASS = Deno.env.get("GALAXY_DIALER_API_PASS") ?? "";
const DIALER = "https://galaxydialer.galaxyfinancial.org";
const SERVER_IP = "5.78.137.26";
const FIRST_LISTEN_EXT = 7901;
const SEAT = /^[A-Za-z0-9_]{2,20}$/;
const ACTIONS = ["phone", "listen", "talk", "take_over", "ring_rep", "remove_agent", "drop_rep"] as const;
type Action = typeof ACTIONS[number];

// deno-lint-ignore no-explicit-any
type Sb = any;

async function dialer(path: "agc/api.php" | "vicidial/non_agent_api.php", fields: Record<string, string>): Promise<string> {
  const res = await fetch(`${DIALER}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ source: "galaxy", user: API_USER, pass: API_PASS, ...fields }).toString(),
    signal: AbortSignal.timeout(12_000),
  });
  const text = await res.text();
  // The dialer can echo the login in an error. It never leaves this function either way.
  return API_PASS ? text.split(API_PASS).join("***") : text;
}
const succeeded = (text: string) => /^\s*SUCCESS/i.test(text);

function randomSecret(length: number): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

/** The seat's conference on the dialer, or null when it is not signed in. */
async function sessionOf(seat: string): Promise<string | null> {
  const text = await dialer("vicidial/non_agent_api.php", { function: "logged_in_agents", stage: "pipe", header: "NO" });
  for (const line of text.split("\n")) {
    const f = line.split("|");
    if ((f[0] ?? "").toLowerCase() === seat.toLowerCase() && /^\d{5,10}$/.test(f[2] ?? "")) return f[2];
  }
  return null;
}

/** The caller's listen phone, made on the dialer the first time. A new one can take a minute to accept its sign-in. */
async function listenPhone(sb: Sb, uid: string): Promise<{ ext: string; secret: string; fresh: boolean }> {
  const { data: have } = await sb.from("dialer_listen_phones").select("ext, secret").eq("user_id", uid).maybeSingle();
  if (have) return { ext: have.ext, secret: have.secret, fresh: false };
  const { data: rows } = await sb.from("dialer_listen_phones").select("ext");
  let next = Math.max(FIRST_LISTEN_EXT, ...((rows ?? []) as { ext: string }[]).map((r) => Number(r.ext) + 1).filter(Number.isFinite));
  for (let tries = 0; tries < 6; tries++, next++) {
    const ext = String(next);
    const secret = randomSecret(22);
    const added = await dialer("vicidial/non_agent_api.php", {
      function: "add_phone", extension: ext, server_ip: SERVER_IP, dialplan_number: ext, voicemail_id: ext, phone_login: ext,
      phone_pass: randomSecret(14), protocol: "PJSIP", registration_password: secret, phone_full_name: `Galaxy listen phone ${ext}`,
      local_gmt: "-7.00", outbound_cid: "0000000000", is_webphone: "N", webphone_auto_answer: "Y", template_id: "WebRTC",
    });
    if (/ALREADY|EXISTS/i.test(added)) continue;
    if (!succeeded(added)) throw new Error("The dialer would not make your listen phone. Try again in a minute.");
    const { error } = await sb.from("dialer_listen_phones").insert({ user_id: uid, ext, secret });
    if (error) throw new Error("Your listen phone was made but not saved. Try again.");
    return { ext, secret, fresh: true };
  }
  throw new Error("No free listen phone number. Tell the office.");
}

/** A rep's cell on file (10 digits) and name, for an active agent. */
async function repPhone(sb: Sb, agentId: string): Promise<{ phone: string; name: string } | null> {
  const { data: a } = await sb.from("agents").select("user_id, display_name, agent_code, status").eq("id", agentId).maybeSingle();
  if (!a?.user_id || a.status !== "active") return null;
  const { data: p } = await sb.from("profiles").select("phone").eq("user_id", a.user_id).maybeSingle();
  const phone = nanpTenDigits(p?.phone ?? null);
  return phone ? { phone, name: (a.display_name ?? a.agent_code ?? "the rep").trim() } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse("POST only", 405);
  if (!API_USER || !API_PASS) return errorResponse("The live floor is not switched on yet.", 503, "not_configured");

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const sb: Sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const { data: who, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !who?.user) return errorResponse("Sign in again.", 401, "signed_out");
  const uid = who.user.id as string;
  const asCaller: Sb = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });

  let body: { action?: string; dialer_user?: string; rep_agent_id?: string } = {};
  try { body = await req.json(); } catch { return errorResponse("Bad request", 400); }
  const action = body.action as Action;
  if (!ACTIONS.includes(action)) return errorResponse("Unknown action", 400);
  const seat = String(body.dialer_user ?? "");
  if (action !== "phone" && !SEAT.test(seat)) return errorResponse("Pick an agent", 400);

  const { data: allowed } = await asCaller.rpc("galaxy_dialer_can_supervise", { p_dialer_user: action === "phone" ? null : seat });
  if (allowed !== true) return errorResponse("That agent is not on your team.", 403, "not_your_team");

  const log = async (ok: boolean, detail: string) => {
    await sb.from("dialer_supervise_log").insert({ user_id: uid, action, dialer_user: seat || null, detail: detail.slice(0, 200), ok });
  };

  try {
    if (action === "phone") {
      const phone = await listenPhone(sb, uid);
      return jsonResponse({ ok: true, ext: phone.ext, secret: phone.secret, fresh: phone.fresh });
    }

    if (action === "listen" || action === "talk") {
      const phone = await listenPhone(sb, uid);
      const session = await sessionOf(seat);
      if (!session) { await log(false, "not signed in"); return jsonResponse({ ok: false, message: "That agent is not signed in to the dialer." }); }
      const r = await dialer("vicidial/non_agent_api.php", {
        function: "blind_monitor", phone_login: phone.ext, session_id: session, server_ip: SERVER_IP, stage: action === "talk" ? "BARGE" : "MONITOR",
      });
      await log(succeeded(r), r.split("|")[0]);
      return jsonResponse(succeeded(r) ? { ok: true } : { ok: false, message: "The dialer did not connect you. Try again." });
    }

    if (action === "take_over" || action === "ring_rep") {
      let number: string;
      let label: string;
      if (action === "take_over") {
        number = (await listenPhone(sb, uid)).ext;
        label = "you";
      } else {
        const rep = body.rep_agent_id ? await repPhone(sb, body.rep_agent_id) : null;
        if (!rep) return jsonResponse({ ok: false, message: "That rep has no cell on file." });
        number = rep.phone;
        label = rep.name;
      }
      const fields: Record<string, string> = { agent_user: seat, function: "transfer_conference", value: "DIAL_WITH_CUSTOMER", phone_number: number };
      // An extension is dialed as it is; a cell goes out through the campaign's own dial rules.
      if (action === "take_over") fields.dial_override = "YES";
      const r = await dialer("agc/api.php", fields);
      await log(succeeded(r), `${action === "take_over" ? "ring watcher" : `ring rep ${label}`}: ${r.split(" - ")[0]}`);
      return jsonResponse(succeeded(r) ? { ok: true, ringing: label } : { ok: false, message: "The dialer would not ring them in. Is the agent still on the call?" });
    }

    const value = action === "remove_agent" ? "LEAVE_3WAY_CALL" : "HANGUP_XFER";
    const r = await dialer("agc/api.php", { agent_user: seat, function: "transfer_conference", value });
    await log(succeeded(r), r.split(" - ")[0]);
    return jsonResponse(succeeded(r) ? { ok: true } : { ok: false, message: "The dialer did not take that. Try again." });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Something went wrong. Try again.";
    await log(false, message).catch((logErr) => console.error("dialer-supervise: log write failed", logErr));
    return jsonResponse({ ok: false, message });
  }
});
