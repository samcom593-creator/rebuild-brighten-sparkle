// post-deal — PL-074
//
// One endpoint to log a deal in two systems with one durable notification:
//   1. Apex DB (deals table) — source of truth for the agent's pipeline.
//      The database trigger queues the single Discord event transactionally.
//   2. AgentLink mirror — best-effort POST to the AgentLink API when a
//      token is present. Logged as a warning on failure (never blocks).
//
// Auth: caller must be authenticated. The agent_id is resolved from the
// caller's JWT (their agents.user_id row). Admins can override by passing
// `agent_id` in the body.

// deno-lint-ignore-file no-explicit-any
import { workspaceDenial } from "../_shared/workspace-access.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { nanpTenDigits } from "../_shared/nanp-phone.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AGENTLINK_TOKEN = Deno.env.get("AGENTLINK_API_TOKEN") ?? "";
const AGENTLINK_BASE = Deno.env.get("AGENTLINK_API_BASE") ?? "https://agentlink.insuracloud.ai/api/v1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  const denied = await workspaceDenial(req);
  if (denied) return denied;
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);

  // Authn — pull caller from JWT
  const authz = req.headers.get("authorization") ?? "";
  if (!authz.startsWith("Bearer ")) return json({ ok: false, error: "unauthorized" }, 401);
  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const { data: userRes, error: userErr } = await sb.auth.getUser(authz.replace("Bearer ", ""));
  if (userErr || !userRes?.user) return json({ ok: false, error: "invalid token" }, 401);
  const userId = userRes.user.id;

  // Body
  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad json" }, 400); }
  const {
    agent_id: bodyAgentId,
    annual_premium,
    carrier_id,
    product_sold,
    client_first_name,
    client_last_name,
    client_phone,
    client_dob,
    policy_number,
    policy_number_pending = false,
    posted_at,
    status = "submitted",
    notes,
  } = body ?? {};
  if (!annual_premium || Number(annual_premium) <= 0)
    return json({ ok: false, error: "annual_premium required and > 0" }, 400);

  if (typeof status !== "string" || status.trim().toLowerCase() === "draft") {
    return json({ ok: false, error: "Use the saved draft form for an unfinished deal." }, 400);
  }
  const policyNumber = typeof policy_number === "string" ? policy_number.trim() : "";
  if (typeof policy_number_pending !== "boolean" || policy_number_pending !== (policyNumber === "")) {
    return json({ ok: false, error: "Enter a policy number or select Pending policy number." }, 400);
  }
  if (policy_number_pending) {
    const phone = typeof client_phone === "string" ? nanpTenDigits(client_phone) : null;
    if (!phone || !/^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(phone)
      || typeof client_first_name !== "string" || !client_first_name.trim()
      || typeof client_last_name !== "string" || !client_last_name.trim()) {
      return json({ ok: false, error: "A pending application needs the client's full name and a valid phone for follow-up." }, 400);
    }
  }

  // Resolve agent_id: explicit override (admin) or current user's agent row
  let agentId: string | null = bodyAgentId ?? null;
  if (!agentId) {
    const { data: agentRow } = await sb.from("agents").select("id").eq("user_id", userId).maybeSingle();
    agentId = agentRow?.id ?? null;
  } else {
    // If overriding, require admin
    const { data: roles } = await sb.from("user_roles").select("role").eq("user_id", userId);
    const isAdmin = (roles ?? []).some((r: any) => r.role === "admin");
    if (!isAdmin) return json({ ok: false, error: "agent_id override requires admin" }, 403);
  }
  if (!agentId) return json({ ok: false, error: "no agent row for caller" }, 400);

  if (typeof carrier_id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(carrier_id)) {
    return json({ ok: false, error: "Select the carrier for this deal." }, 400);
  }

  // 1) Insert into deals
  const { data: deal, error: insErr } = await sb.from("deals").insert({
    agent_id: agentId,
    submitted_by_user_id: userId,
    carrier_id,
    annual_premium: Number(annual_premium),
    product_sold: product_sold ?? null,
    client_first_name: client_first_name ?? null,
    client_last_name: client_last_name ?? null,
    client_phone: client_phone ?? null,
    client_dob: client_dob ?? null,
    policy_number: policyNumber,
    status,
    source: "apex",
    notes: notes ?? null,
    posted_at: posted_at ?? new Date().toISOString(),
  }).select("id, agent_id, annual_premium, posted_at").single();
  if (insErr || !deal) {
    const httpStatus = insErr?.code === "42501" ? 403 : insErr?.code === "P0001" ? 409 : insErr?.code === "22023" ? 400 : 500;
    return json({ ok: false, error: insErr?.message ?? "insert failed" }, httpStatus);
  }

  // 2) AgentLink mirror — best-effort, skip if no token
  let agentlinkOk = false;
  let agentlinkSkipped = false;
  if (!AGENTLINK_TOKEN || policy_number_pending) {
    agentlinkSkipped = true;
  } else {
    try {
      const r = await fetch(`${AGENTLINK_BASE}/deals`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": AGENTLINK_TOKEN,
        },
        body: JSON.stringify({
          source_id: deal.id,
          annual_premium: Number(annual_premium),
          product: product_sold ?? null,
          client_first_name: client_first_name ?? null,
          client_last_name: client_last_name ?? null,
          posted_at: deal.posted_at,
          notes: notes ?? null,
        }),
      });
      agentlinkOk = r.ok;
      if (!r.ok) console.warn("agentlink mirror non-ok", r.status, (await r.text()).slice(0, 200));
    } catch (e) {
      console.warn("agentlink mirror error", e);
    }
  }

  return json({
    ok: true,
    deal,
    discord: "queued_by_database",
    agentlink: agentlinkSkipped ? "skipped_no_token" : agentlinkOk ? "ok" : "failed",
  });
});
