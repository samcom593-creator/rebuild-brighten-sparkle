import { workspaceDenial } from "../_shared/workspace-access.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import { ETHOS_CONSUMER_COVERAGE_URL } from "../_shared/ethos-consumer-campaign.ts";
import { CLIENT_SERVICE_EVENTS, UUID_PATTERN } from "../_shared/client-service-calendly.ts";
import { isHoneypotTripped } from "../_shared/intake-guard.ts";
import { CLIENT_SERVICE_SCHEDULING_LINKS } from "../_shared/scheduling-links.ts";

const database = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const states = /^(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)$/;
const intents = ["policy", "application", "coverage"];
const statuses = ["open", "waiting_client", "waiting_carrier", "resolved", "paid_active", "closed"];
const reasons = ["policy_details", "beneficiary", "payment", "claim", "finish_application", "mortgage", "family", "permanent", "other"];
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

function field(body: Record<string, unknown>, key: string) {
  return typeof body[key] === "string" ? body[key].trim() : "";
}

function validEmail(email: string) {
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
}

async function ownerId() {
  const { data, error } = await database.rpc("fn_recruit_sam_user_id");
  return error || typeof data !== "string" ? null : data;
}

async function scope(state: string) {
  const owner = await ownerId();
  if (!owner) return { licensed: false, ethos: false };
  const { data, error } = await database.from("ethos_consumer_license_scope")
    .select("license_verified_at,ethos_eligible,ethos_verified_at")
    .eq("owner_user_id", owner).eq("state", state).eq("license_status", "active")
    .gt("license_expires_at", new Date().toISOString()).maybeSingle();
  const now = Date.now();
  const licensed = Boolean(!error && data?.license_verified_at && Date.parse(data.license_verified_at) <= now);
  const ethos = Boolean(licensed && data?.ethos_eligible && data.ethos_verified_at && Date.parse(data.ethos_verified_at) <= now);
  return { licensed, ethos };
}

const agentEvents: Record<string, string> = {
  "licensed-call": "8c2e9805-4638-44b9-bdce-1fe969ad47d8",
  "onboarding-call": "9e76c9f9-263b-4c39-9689-3b3941f6b15f",
  "licensing-call": "08e15973-dee6-4c55-91a1-9cd5e630383e",
  "licensing-questions": "395e89b9-9bc0-456c-8b1a-d03e2d6d331a",
  "manager-call": "7f420081-5873-4aa6-a20a-d48497dcb484",
  "one-on-one": "70f514ee-3535-4daa-9581-3dced830b1d8",
};

async function booking(body: Record<string, unknown>, request: Request) {
  const key = field(body, "event");
  const consumer = Object.entries(CLIENT_SERVICE_EVENTS).find(([, item]) =>
    item.intent === key && item.slug !== "mortgage-review");
  if (!consumer && !Object.hasOwn(agentEvents, key)) return response({ ok: false }, 400);
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const { data: allowed, error } = await database.rpc("check_rate_limit", {
    _bucket_key: `booking-widget:${ip}`, _max_requests: 40, _window_seconds: 300,
  });
  if (error || allowed !== true) return response({ ok: false }, error ? 503 : 429);
  if (consumer) {
    const state = field(body, "state");
    if (Deno.env.get("CLIENT_SERVICE_BOOKING_ENABLED") !== "true" ||
        (key !== "policy" && (!states.test(state) || !(await scope(state)).licensed))) {
      return response({ ok: false }, 403);
    }
  }
  const owner = consumer?.[0] ?? `https://api.calendly.com/event_types/${agentEvents[key]}`;
  const token = Deno.env.get("CALENDLY_API_TOKEN");
  if (!token) return response({ ok: false }, 503);
  try {
    const result = await fetch("https://api.calendly.com/scheduling_links", {
      method: "POST", signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ owner, owner_type: "EventType", max_event_count: 1 }),
    });
    if (!result.ok) return response({ ok: false }, 503);
    const link = (await result.json())?.resource;
    if (link?.owner !== owner || typeof link.booking_url !== "string" ||
        !/^https:\/\/calendly\.com\/d\/[a-z0-9-]+(?:\/[a-z0-9-]+)?\/?$/i.test(link.booking_url) ||
        /apex/i.test(link.booking_url)) return response({ ok: false }, 503);
    return response({ ok: true, url: link.booking_url });
  } catch {
    return response({ ok: false }, 503);
  }
}

async function callback(body: Record<string, unknown>, request: Request) {
  if (isHoneypotTripped(body)) return response({ ok: false }, 400);
  const intent = field(body, "intent"), first_name = field(body, "first_name");
  const email = field(body, "email").toLowerCase(), state = field(body, "state");
  const reason = field(body, "reason"), request_key = field(body, "request_key");
  const preferred = field(body, "preferred_callback");
  if (preferred && (intent !== "policy" || !["Morning (9 AM–noon)", "Afternoon (noon–3 PM)", "Late afternoon (3–5 PM)"].includes(preferred))) return response({ ok: false }, 400);
  const rawPhone = field(body, "phone");
  const phone = rawPhone.replace(/\D/g, "");
  if (!intents.includes(intent) || !first_name || first_name.length > 80 || !validEmail(email) ||
    !states.test(state) || !UUID_PATTERN.test(request_key) || !/^1?[2-9][0-9]{9}$/.test(phone) ||
    rawPhone.length > 32 || (reason && !reasons.includes(reason)) || body.permission !== true) {
    return response({ ok: false, error: "Check your contact details and confirm the callback request." }, 400);
  }
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const { data: allowed, error: rateError } = await database.rpc("check_rate_limit", {
    _bucket_key: `client-service:${ip}`, _max_requests: 8, _window_seconds: 300,
  });
  if (rateError || allowed !== true) return response({ ok: false }, rateError ? 503 : 429);
  const owner = await ownerId();
  if (!owner) return response({ ok: false }, 503);
  const requestedAt = new Date();
  const urgent = reason === "payment" || reason === "claim";
  const dueAt = new Date(requestedAt.getTime() + (urgent ? 0 : 24 * 60 * 60 * 1000));
  const { data: saved, error } = await database.from("client_service_cases").upsert({
    owner_user_id: owner, intent, source: "callback", first_name, email, phone, state,
    book_invitation: intent === "policy" && body.book_invitation === true, preferred_callback: preferred || null, reason: reason || null, request_key, callback_requested_at: requestedAt.toISOString(), due_at: dueAt.toISOString(),
  }, { onConflict: "request_key", ignoreDuplicates: true }).select("id").maybeSingle();
  if (error) return response({ ok: false }, 503);
  if (!saved) {
    const { data, error: lookupError } = await database.from("client_service_cases")
      .select("id").eq("request_key", request_key).eq("email", email).eq("phone", phone)
      .eq("intent", intent).eq("owner_user_id", owner).maybeSingle();
    if (lookupError || !data) return response({ ok: false }, 409);
  }
  return response({ ok: true });
}

async function staff(action: string, body: Record<string, unknown>, request: Request) {
  const denied = await workspaceDenial(request);
  if (denied) return denied;
  const token = request.headers.get("authorization")?.replace(/^Bearer /i, "");
  if (!token) return response({ ok: false }, 401);
  const { data: { user }, error: authError } = await database.auth.getUser(token);
  if (authError || !user) return response({ ok: false }, 401);
  if (action === "book_summary") {
    const { data, error } = await database.rpc("client_service_list", { p_user: user.id });
    if (error) return response({ ok: false }, 503);
    return data?.book_summary ? response(data.book_summary) : response({ ok: false }, 403);
  }
  if (action === "list") {
    const { data, error } = await database.rpc("client_service_list", { p_user: user.id });
    return error ? response({ ok: false }, 503) : response({ ok: true, ...data });
  }
  const id = field(body, "id");
  if (!UUID_PATTERN.test(id)) return response({ ok: false }, 400);
  if (action === "claim") {
    const { data, error } = await database.rpc("client_service_claim_deal", { p_user: user.id, p_deal: id });
    if (error) return response({ ok: false }, 503);
    return data ? response({ ok: true }) : response({ ok: false }, 404);
  }
  const status = field(body, "status"), evidence = field(body, "evidence"), due = field(body, "due_at");
  if (!statuses.includes(status) || evidence.length < 4 || evidence.length > 500 ||
    !due || !Number.isFinite(Date.parse(due))) return response({ ok: false }, 400);
  const now = new Date().toISOString();
  const { data, error } = await database.from("client_service_cases")
    .update({ status, evidence, evidence_at: now, due_at: new Date(due).toISOString(), updated_at: now })
    .eq("id", id).eq("owner_user_id", user.id).select("id").maybeSingle();
  if (error) return response({ ok: false }, 503);
  return data ? response({ ok: true }) : response({ ok: false }, 404);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return response({ ok: false }, 405);

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return response({ ok: false }, 413);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return response({ ok: false }, 400);
    body = parsed;
  } catch {
    return response({ ok: false }, 400);
  }
  const action = field(body, "action");
  if (action === "config") {
    const state = field(body, "state");
    const eligibility = states.test(state) ? await scope(state) : { licensed: false, ethos: false };
    const active = Deno.env.get("CLIENT_SERVICE_BOOKING_ENABLED") === "true";
    const quoteActive = Deno.env.get("CLIENT_SERVICE_ETHOS_ENABLED") === "true";
    const links = Object.fromEntries(Object.values(CLIENT_SERVICE_EVENTS)
      .filter(({ intent, slug }) => active && slug !== "mortgage-review" && (intent === "policy" || eligibility.licensed))
      .map(({ intent }) => [intent, CLIENT_SERVICE_SCHEDULING_LINKS[intent]]));
    return response({ ok: true, links, quote: quoteActive && eligibility.ethos ? ETHOS_CONSUMER_COVERAGE_URL : null });
  }
  if (action === "booking") return await booking(body, request);
  if (action === "callback") return await callback(body, request);
  if (["list", "claim", "update", "book_summary"].includes(action)) return await staff(action, body, request);
  return response({ ok: false }, 400);
});
