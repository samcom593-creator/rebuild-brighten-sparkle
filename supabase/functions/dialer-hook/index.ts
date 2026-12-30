// MP-311 Galaxy call screen: what the dialer tells the portal.
//
// Three callers, two levels of trust:
//   POST /dialer-hook/<push key>            the agent page's own "push events" (sent by the agent's browser).
//                                           Treated as a hint about that one agent's screen: it can move that
//                                           login's status and nothing else. It never carries lead details.
//   GET  /dialer-hook?k=<hook key>&t=start  the dialer server, when it hands a call to an agent (who is on the line).
//   GET  /dialer-hook?k=<hook key>&t=dispo  the dialer server, when the agent saves the outcome (the call log).
// The two keys are function secrets (DIALER_PUSH_KEY, DIALER_HOOK_KEY). With either one unset that door stays shut.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const USER = /^[A-Za-z0-9_]{2,20}$/;
const EVENT = /^[a-z0-9_]{2,40}$/;
const MAX_BODY = 4000;

// Lead details the call screen shows. Nothing else from the dialer is kept (no address, no email).
const LEAD_FIELDS: Record<string, number> = {
  lead_id: 20, first_name: 60, last_name: 60, city: 60, state: 4, postal_code: 12, phone_number: 20,
  date_of_birth: 12, comments: 600, vendor_lead_code: 60, list_id: 20, campaign: 20, call_id: 60,
};

function sameKey(given: string, expected: string): boolean {
  if (!expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function clean(value: string | null, max: number): string {
  // The dialer leaves its own placeholder in place when a field is empty.
  const text = (value ?? "").replace(/--A--[a-z_0-9]+--B--/gi, "").replace(/[\u0000-\u001f]+/g, " ").trim();
  return text.slice(0, max);
}

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const supabase = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    if (req.method === "POST") {
      const given = url.pathname.split("/").filter(Boolean).pop() ?? "";
      if (!sameKey(given, Deno.env.get("DIALER_PUSH_KEY") ?? "")) return text("no", 403);
      const raw = await req.text();
      if (raw.length > MAX_BODY) return text("too large", 413);
      const form = new URLSearchParams(raw);
      const user = (form.get("user") ?? "").trim();
      const event = (form.get("event") ?? "").trim();
      if (!USER.test(user) || !EVENT.test(event)) return text("ignored");
      const counter = Number.parseInt(form.get("counter") ?? "", 10);
      const { data, error } = await supabase().rpc("galaxy_dialer_event", {
        p_user: user,
        p_event: event,
        p_message: clean(form.get("message"), 300),
        p_lead_id: clean(form.get("lead_id"), 20),
        p_counter: Number.isFinite(counter) && counter >= 0 && counter < 2_000_000_000 ? counter : null,
      });
      if (error) { console.error("dialer-hook event failed", error.code); return text("error", 500); }
      return text(String(data ?? "ok"));
    }

    if (req.method === "GET") {
      if (!sameKey(url.searchParams.get("k") ?? "", Deno.env.get("DIALER_HOOK_KEY") ?? "")) return text("no", 403);
      const kind = url.searchParams.get("t");
      const user = clean(url.searchParams.get("user"), 20);
      if (!USER.test(user)) return text("ignored");

      if (kind === "start") {
        const lead: Record<string, string> = {};
        for (const [field, max] of Object.entries(LEAD_FIELDS)) {
          const value = clean(url.searchParams.get(field), max);
          if (value) lead[field] = value;
        }
        if (!lead.lead_id) return text("ignored");
        const { data, error } = await supabase().rpc("galaxy_dialer_call_start", { p_user: user, p_lead: lead });
        if (error) { console.error("dialer-hook start failed", error.code); return text("error", 500); }
        return text(String(data ?? "ok"));
      }

      if (kind === "dispo") {
        const call: Record<string, string> = {};
        const fields: Record<string, number> = {
          lead_id: 20, campaign: 20, list_id: 20, vendor_lead_code: 60, first_name: 60, last_name: 60, state: 4,
          status: 12, talk_seconds: 6, call_id: 60, recording_id: 20, callback_at: 24,
        };
        for (const [field, max] of Object.entries(fields)) {
          const value = clean(url.searchParams.get(field), max);
          if (value) call[field] = value;
        }
        const phone = clean(url.searchParams.get("phone_number"), 20);
        if (phone) call.phone = phone;
        if (!call.lead_id) return text("ignored");
        const { data, error } = await supabase().rpc("galaxy_dialer_call_done", { p_user: user, p_call: call });
        if (error) { console.error("dialer-hook dispo failed", error.code); return text("error", 500); }
        return text(data ? "logged" : "ignored");
      }
      return text("ignored");
    }
    return text("no", 405);
  } catch (_err) {
    console.error("dialer-hook failed");
    return text("error", 500);
  }
});
