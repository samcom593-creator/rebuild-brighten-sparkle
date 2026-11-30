// calendly-backfill — MP-264 reconciliation (2026-07-24)
//
// WHY THIS EXISTS
//   Webhooks get missed. The 2026-06/07 outage lost 105 bookings and stayed
//   invisible for six weeks because "no rows arrived" and "quiet week" look
//   identical from inside the database. A poller that reconciles against
//   Calendly's own record is the only thing that makes capture honest — this
//   function alone would have caught all 105 on day one.
//
//   Runs on a 6-hour cron. Idempotent: upserts on calendly_event_uri, so
//   re-running is free and safe.
//
// AUTH
//   Requires the CALENDLY_API_TOKEN secret (a Calendly Personal Access Token).
//   If it is unset this function returns 503 and writes nothing — it does NOT
//   return a cheerful 200 having reconciled zero events. Reporting success
//   while doing nothing is the exact bug this whole workstream exists to kill.
//
//   NOTE (2026-07-24): the token is not yet set. Minting a Calendly PAT
//   requires passing an MFA challenge (POST /api/integrations/personal_access_tokens
//   returns {"type":"mfa_required"}), which is a second-factor boundary on
//   Sam's own device and is not something to route around. Everything else is
//   built and deployed; this starts reconciling the moment the secret lands.

// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { clientServiceBooking, clientServiceEventType } from "../_shared/client-service-calendly.ts";
import { classifyCalendlyEvent, inviteeIsNoShow, utmApplicationId } from "../_shared/calendly-classify.ts";
import { parseWp3Cutoff } from "../_shared/wp3-cutoff.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });

// Token source, in order: env secret (preferred) -> service-role-only
// apex_edge_secrets row. The DB fallback exists because the Supabase management
// PAT is dead and there is no MCP set-secret tool, so the MFA-gated Calendly PAT
// can only be delivered via SQL. Resolved per-request into this module-level
// mutable, which cal() reads.
let CALENDLY_TOKEN = "";
async function resolveCalendlyToken(): Promise<string> {
  const envTok = (Deno.env.get("CALENDLY_API_TOKEN") ?? "").trim();
  if (envTok) return envTok;
  const { data } = await sb.from("apex_edge_secrets")
    .select("value").eq("key", "CALENDLY_API_TOKEN").maybeSingle();
  return (data?.value ?? "").trim();
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

function tokenMatches(presented: string, expected: string): boolean {
  if (!presented || !expected || presented.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= presented.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function recordRun(
  startedAt: string,
  status: "ok" | "failed",
  seen: number,
  upserted: number,
  failed: number,
  error: string | null,
): Promise<string | null> {
  const { error: logError } = await sb.from("calendly_reconciliation_runs").insert({
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    status,
    records_seen: seen,
    records_upserted: upserted,
    records_failed: failed,
    error_redacted: error?.slice(0, 300) ?? null,
  });
  return logError?.message ?? null;
}

async function cal(pathOrUrl: string): Promise<any> {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `https://api.calendly.com${pathOrUrl}`;
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${CALENDLY_TOKEN}`, "Content-Type": "application/json" },
  });
  if (!r.ok) throw new Error(`Calendly ${r.status} on ${url}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/** Both live booking forms ask for Instagram, just under different labels. */
function extractInstagram(qa: any[]): string | null {
  for (const q of qa ?? []) {
    if (/instagram|ig handle/i.test(String(q?.question ?? ""))) {
      const a = String(q?.answer ?? "").trim().replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, "").replace(/\/+$/, "").replace(/^@+/, "");
      if (a) return a;
    }
  }
  return null;
}

function extractAnswer(qa: any[], needle: RegExp): string | null {
  for (const q of qa ?? []) {
    if (needle.test(String(q?.question ?? ""))) {
      const a = String(q?.answer ?? "").trim();
      if (a) return a;
    }
  }
  return null;
}

const PLACEHOLDER_EMAILS = new Set(["name@noname.com", "noname@noname.com", "test@test.com", "none@none.com", "n/a@gmail.com"]);
const cleanEmail = (e: string | null | undefined) => {
  const v = (e ?? "").trim().toLowerCase();
  return !v || PLACEHOLDER_EMAILS.has(v) ? null : v;
};

/** Shared with calendly-webhook so the 15-minute reconcile cannot overwrite the webhook's track. */
const classify = classifyCalendlyEvent;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const botToken = (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim();
  if (!tokenMatches(presented, SUPABASE_KEY) && !tokenMatches(presented, botToken)) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }

  const startedAt = new Date().toISOString();

  CALENDLY_TOKEN = await resolveCalendlyToken();
  if (!CALENDLY_TOKEN) {
    await recordRun(startedAt, "failed", 0, 0, 0, "CALENDLY_API_TOKEN not set");
    // Fail loud. Never a 200 that reconciled nothing.
    return json({
      ok: false,
      error: "CALENDLY_API_TOKEN not set",
      detail:
        "Reconciliation cannot run without a Calendly Personal Access Token. " +
        "Minting one requires clearing Calendly's MFA challenge. Deliver the token " +
        "(env CALENDLY_API_TOKEN or apex_edge_secrets) and this reconciles on the next tick.",
    }, 503);
  }

  const url = new URL(req.url);
  const sinceParam = url.searchParams.get("since");
  const since = sinceParam
    ? new Date(sinceParam)
    : new Date(Date.now() - 90 * 24 * 3600 * 1000);
  const until = new Date(Date.now() + 60 * 24 * 3600 * 1000);

  try {
    const me = await cal("/users/me");
    const userUri: string = me?.resource?.uri;
    if (!userUri) throw new Error("could not resolve current user uri");

    let next: string | null =
      `/scheduled_events?user=${encodeURIComponent(userUri)}` +
      `&min_start_time=${since.toISOString()}&max_start_time=${until.toISOString()}` +
      `&count=100&sort=start_time:asc`;

    let seen = 0, upserted = 0, failed = 0, noShows = 0;
    // Forward-only (WP3): a Calendly no-show becomes an outcome here only for calls
    // scheduled after go-live. This reconcile walks 90 days, and every new no_show
    // outcome enqueues a candidate.interview_noshow Slack post, so syncing history
    // would burst one post per old no-show. Missing/garbled setting = sync none.
    const { data: cutRow } = await sb.from("system_settings").select("value").eq("key", "wp3_recruit_sla_cutoff").maybeSingle();
    const noShowCutoffMs = parseWp3Cutoff(cutRow?.value);
    const errors: string[] = [];

    while (next) {
      const page: any = await cal(next);
      for (const ev of page?.collection ?? []) {
        seen++;
        try {
          const uuid = String(ev.uri).split("/").pop();
          const inv: any = await cal(`/scheduled_events/${uuid}/invitees?count=100`);
          if (clientServiceEventType(ev)) {
            // The legacy consumer event is historical until a deliberate cutover.
            // Reconciliation should not produce a new callback from months-old bookings.
            if (Date.parse(ev.start_time) < Date.parse("2026-11-30T08:02:00Z")) continue;
            for (const invitee of inv?.collection ?? []) {
              const booking = clientServiceBooking(ev, invitee);
              if (!booking) {
                failed++;
                continue;
              }
              const { error } = await sb.rpc("client_service_record_booking", booking);
              if (error) {
                failed++;
                if (errors.length < 5) errors.push("consumer booking write failed");
              } else upserted++;
            }
            continue;
          }
          const i = inv?.collection?.[0] ?? {};
          const qa = i?.questions_and_answers ?? [];

          const instagram = extractInstagram(qa);
          const email = cleanEmail(i?.email);
          const phone =
            i?.text_reminder_number ?? ev?.location?.location ?? null;

          // utm_content (our own link) first, the same order as calendly-webhook; this
          // upsert runs every 15 minutes and would otherwise replace a utm match.
          let applicationId: string | null = null;
          let matchMethod = "none";
          const utmApp = utmApplicationId(i?.tracking);
          if (utmApp) {
            const { data: utmRow } = await sb.from("applications").select("id").eq("id", utmApp).maybeSingle();
            if (utmRow?.id) { applicationId = utmRow.id; matchMethod = "utm"; }
          }
          if (!applicationId) {
            const { data: match } = await sb.rpc("resolve_application_for_invitee", {
              p_email: email, p_phone: phone, p_instagram: instagram,
            });
            applicationId = Array.isArray(match) && match.length ? match[0]?.application_id ?? null : null;
            matchMethod = Array.isArray(match) && match.length ? match[0]?.match_method ?? "none" : "none";
          }

          const { error } = await sb.from("interview_events").upsert({
            source: "calendly",
            calendly_event_uri: ev.uri,
            calendly_invitee_uri: i?.uri ?? null,
            event_type_name: ev.name ?? null,
            call_track: classify(ev.name ?? null, ev?.event_type?.slug ?? null),
            application_id: applicationId,
            match_method: matchMethod,
            invitee_name: (i?.name ?? "").trim() || null,
            invitee_email: email,
            invitee_phone: phone,
            instagram_handle: instagram,
            invitee_status: extractAnswer(qa, /status/i),
            prep_notes: extractAnswer(qa, /prepare|anything else|share anything/i),
            scheduled_at: ev.start_time,
            ended_at: ev.end_time ?? null,
            canceled_at: ev.status === "canceled" ? (ev?.cancellation?.created_at ?? new Date().toISOString()) : null,
            cancel_reason: ev?.cancellation?.reason ?? null,
            reschedule_url: i?.reschedule_url ?? null,
            cancel_url: i?.cancel_url ?? null,
            was_rescheduled: Boolean(i?.old_invitee),
          }, { onConflict: "calendly_event_uri" });

          if (error) { failed++; if (errors.length < 5) errors.push(error.message); }
          else {
            upserted++;
            // Calendly's own no-show mark becomes the outcome through the one disposition
            // writer, only while no person has recorded one.
            if (inviteeIsNoShow(i) && ev.status !== "canceled"
                && Number.isFinite(noShowCutoffMs) && Date.parse(ev.start_time) >= noShowCutoffMs) {
              const { data: row } = await sb.from("interview_events")
                .select("id, outcome").eq("calendly_event_uri", ev.uri).maybeSingle();
              if (row?.id && !row.outcome) {
                const { error: dispErr } = await sb.rpc("cc_dispose_interview", {
                  p_id: row.id, p_outcome: "no_show", p_notes: "Calendly no-show mark (reconcile)",
                });
                if (dispErr) { failed++; if (errors.length < 5) errors.push(`no_show: ${dispErr.message}`); }
                else noShows++;
              }
            }
          }
        } catch (e) {
          failed++;
          if (errors.length < 5) errors.push((e as Error).message);
        }
      }
      next = page?.pagination?.next_page ?? null;
    }

    // Any failure at all is reported as a non-2xx so the cron surfaces it.
    const ok = failed === 0;
    const runLogError = await recordRun(startedAt, ok ? "ok" : "failed", seen, upserted, failed, errors.join("; ") || null);
    if (runLogError) {
      return json({ ok: false, seen, upserted, failed, errors, error: `reconciliation completed but health receipt failed: ${runLogError}` }, 500);
    }
    return json({ ok, seen, upserted, failed, no_shows_recorded: noShows, errors, since: since.toISOString() }, ok ? 200 : 500);
  } catch (e) {
    const error = (e as Error).message;
    await recordRun(startedAt, "failed", 0, 0, 1, error);
    return json({ ok: false, error }, 500);
  }
});
