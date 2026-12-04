// send-agent-onboarding-email
import { workspaceDenial } from "../_shared/workspace-access.ts";
import { SPAM_NOTE_HTML, SPAM_NOTE_TEXT } from "../_shared/spam-note.ts";
import { humanize } from "../_shared/humanize.ts";
//
// Drains agent_onboarding_queue: licensed online-training, team Slack,
// get-licensed, scripts-packet, onboarding-call and onboarding-call reminder
// emails.
//
// Triggered by pg_cron job 111 (apex-agent-onboarding-emails-hourly, :07).
// WP6 (2026-11-10) unscheduled the old 15:00/16:00 UTC "10 AM Central" jobs:
// fn_next_onboarding_window() returns now(), so they only overlapped job 111.
// Also invoked by the admin "resend onboarding email" buttons.
//
// Rows are taken with claim_onboarding_queue_batch() (FOR UPDATE SKIP LOCKED +
// a 10-minute lease), so two overlapping invocations never send the same row.
// POST {"dry_run": true} previews decisions: no claim, no link minting, no
// send, no writes.
//
// Per APEX Operating Contract: NO fake success. A Resend 200 with non-JSON
// body or missing `data.id` is treated as FAILURE and we increment the
// attempt counter instead of marking sent.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
// 2.90.1 is the build proven to boot (2026-08-17: an unpinned/older esm.sh
// supabase-js died at boot on ws's optional native deps).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import {
  buildOnboardingCallReminderEmail,
  FIELD_COURSE_URL,
  isReminderKind,
  reminderEligibleAtSend,
  type ReminderKind,
} from "./reminders.ts";
import { refusalFor } from "./refusal.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

function tokenMatches(presented: string, expected: string): boolean {
  if (!presented || !expected || presented.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= presented.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

interface QueueRow {
  id: string;
  agent_id: string;
  // "discord" is a legacy kind name: it delivers the Slack team-access email (no Discord).
  email_kind: "course" | "discord" | "hired_whatsapp" | "onboarding_call" | "get_licensed" | "scripts_packet" | ReminderKind;
  attempt_count: number;
  meta: Record<string, unknown> | null;
  created_at?: string | null;
}

interface Settings {
  resend_api_key: string | null;
  community_invite_url: string | null;
  discord_invite_url: string | null;
  from_address: string;
  // Lane 3 (2026-08-26): onboarding-call booking link.
  onboarding_call_event_type_uri: string | null;
  onboarding_call_scheduling_url: string | null;
  calendly_api_token: string | null;
  // WP6: reminders only for hires created at/after this instant (forward-only).
  reminder_cutoff_ms: number | null;
}

// This worker intentionally queries migrations newer than the checked-in
// generated Database type. Keep the service-role client schema-loose here so
// Deno validates the real runtime contract instead of inferring every row as
// `never` until types are regenerated after deployment.
async function loadSettings(sb: any): Promise<Settings> {
  const { data } = await sb
    .from("system_settings")
    .select("key,value")
    .in("key", [
      "resend_api_key",
      "discord_invite_url",
      "slack_community_invite_url",
      "onboarding_email_from_address",
      "onboarding_call_event_type_uri",
      "onboarding_call_scheduling_url",
      "onboarding_wp6_cutoff_at",
    ]);

  const map = new Map<string, string | null>();
  for (const row of (data ?? []) as Array<{ key: string; value: string | null }>) {
    map.set(row.key, row.value);
  }

  // Env can override system_settings (preferred for secrets).
  const envResend = Deno.env.get("RESEND_API_KEY");

  // Slack is the primary team app. Keep the legacy Discord setting only as a
  // fallback so an operator cannot strand a hire while settings are migrated.
  const slackRaw = map.get("slack_community_invite_url");
  const discordRaw = map.get("discord_invite_url");
  // No Discord fallback: a missing Slack invite asks the hire to reply for the link instead of
  // pointing a "Join the APEX Slack" button at a Discord server.
  const communityRaw = slackRaw && slackRaw.trim().length > 0 ? slackRaw : null;
  const communityUrl = communityRaw && communityRaw.trim().length > 0 ? communityRaw.trim() : null;
  const fromRaw = map.get("onboarding_email_from_address");
  const fromAddr = fromRaw && fromRaw.trim().length > 0
    ? fromRaw.trim()
    : "Sam James <sam@galaxyfinancial.org>";

  const eventTypeRaw = map.get("onboarding_call_event_type_uri");
  const schedulingRaw = map.get("onboarding_call_scheduling_url");
  const calendlyTok = (Deno.env.get("CALENDLY_API_TOKEN") ?? "").trim();
  const cutoffRaw = (map.get("onboarding_wp6_cutoff_at") ?? "").trim();
  const cutoffMs = cutoffRaw ? Date.parse(cutoffRaw) : NaN;

  return {
    resend_api_key: envResend && envResend.length > 8 ? envResend : (map.get("resend_api_key") ?? null),
    community_invite_url: communityUrl,
    discord_invite_url: discordRaw && discordRaw.trim().length > 0 ? discordRaw.trim() : null,
    from_address: fromAddr,
    onboarding_call_event_type_uri: eventTypeRaw && eventTypeRaw.trim().length > 0 ? eventTypeRaw.trim() : null,
    onboarding_call_scheduling_url: schedulingRaw && schedulingRaw.trim().length > 0 ? schedulingRaw.trim() : null,
    calendly_api_token: calendlyTok.length > 8 ? calendlyTok : null,
    // Unset or unparseable = no reminder is eligible (never "everyone").
    reminder_cutoff_ms: Number.isFinite(cutoffMs) ? cutoffMs : null,
  };
}

/**
 * Lane 3 (2026-08-26): the booking link for the onboarding-call email.
 * Preferred: a single-use Calendly scheduling link minted server-side (one
 * booking, dies after use, cannot be forwarded). Needs CALENDLY_API_TOKEN (the
 * same secret calendly-backfill reconciles with) + the event type URI. Falls
 * back to the event type's public scheduling URL and records WHY, so the queue
 * row never claims a single-use link it did not get.
 */
async function resolveOnboardingBookingLink(
  settings: Settings,
): Promise<{ url: string; kind: "single_use" | "event_type"; error: string | null } | null> {
  const fallback = (reason: string) => {
    const url = settings.onboarding_call_scheduling_url;
    return url ? { url, kind: "event_type" as const, error: reason } : null;
  };
  if (!settings.calendly_api_token) return fallback("CALENDLY_API_TOKEN not set");
  if (!settings.onboarding_call_event_type_uri) return fallback("onboarding_call_event_type_uri not set");
  try {
    const r = await fetch("https://api.calendly.com/scheduling_links", {
      method: "POST",
      headers: { Authorization: `Bearer ${settings.calendly_api_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        max_event_count: 1,
        owner: settings.onboarding_call_event_type_uri,
        owner_type: "EventType",
      }),
    });
    const text = await r.text();
    if (!r.ok) return fallback(`Calendly ${r.status}: ${text.slice(0, 160)}`);
    const parsed = JSON.parse(text) as { resource?: { booking_url?: string } };
    const url = parsed.resource?.booking_url;
    if (url && url.startsWith("https://")) return { url, kind: "single_use", error: null };
    return fallback(`single-use link response had no booking_url: ${text.slice(0, 160)}`);
  } catch (err) {
    return fallback(`single-use link fetch failed: ${String(err)}`);
  }
}

function firstName(fullName: string | null | undefined): string {
  if (!fullName) return "there";
  const cleaned = fullName.trim();
  if (!cleaned) return "there";
  return cleaned.split(/\s+/)[0];
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// MP-357: the UNLICENSED path. Sam: "they don't have to go through any of the
// APEX training courses at all for a licence. What they go over is the 'how to
// get your insurance licence' video." Before this they received the APEX SALES
// course, which is the wrong material for someone who cannot yet sell, and no
// invite and no questions call because the enqueue trigger skipped them
// entirely. /get-licensed is an existing PUBLIC page carrying the licensing
// video and the XCEL partner link, so this points at it rather than inventing a
// second surface that would drift from it.
function buildGetLicensedEmail(
  name: string,
  bookingUrl: string | null,
): { subject: string; html: string; text: string } {
  const fn = escapeHtml(firstName(name));
  const licenseUrl = "https://galaxyfinancial.org/get-licensed";
  const subject = "Step 1 — get your insurance licence";

  const text = [
    `Hey ${fn},`,
    ``,
    `Welcome to Galaxy. One thing stands between you and writing business: your state licence.`,
    ``,
    `Start here — the walkthrough video and the course link: ${licenseUrl}`,
    ``,
    SPAM_NOTE_TEXT,
    ``,
    `You do NOT need the Galaxy sales training yet. That unlocks the day your licence lands.`,
    bookingUrl ? `Questions? Book a call any time: ${bookingUrl}` : `Questions? Reply here and your manager will get you on a call.`,
    ``,
    `Every step you take gets posted to the team — you'll see the whole floor moving with you.`,
  ].join("\n");

  const html = `
  <p>Hey ${fn},</p>
  <p>Welcome to Galaxy. One thing stands between you and writing business: <strong>your state licence</strong>.</p>
  <p><a href="${escapeHtml(licenseUrl)}" style="display:inline-block;padding:12px 20px;background:#EDB81D;color:#0a0f1a;text-decoration:none;border-radius:6px;font-weight:600;">Start here — how to get licensed</a></p>
  ${SPAM_NOTE_HTML}
  <p>You do <strong>not</strong> need the Galaxy sales training yet. That unlocks the day your licence lands.</p>
  ${bookingUrl ? `<p><a href="${escapeHtml(bookingUrl)}">Questions? Book a call any time</a></p>` : `<p>Questions? Reply here and your manager will get you on a call.</p>`}
  <p style="color:#666;font-size:13px;">Every step you take gets posted to the team — you'll see the whole floor moving with you.</p>`;

  return { subject, html, text };
}

// MP-FIRST-STEPS (2026-11-26). Sam: a hire he had just called "said he didn't get any of the links …
// steps forward must be extremely clear: what training videos to watch, join the Discord, all of that."
// Resend showed the four onboarding emails DELIVERED to that hire; they had gone out from the retired
// apex-financial.org sender while talking about Galaxy, and they split the links across four mails. This
// one email now carries every first step with its real link, in order, so a hire who finds only one of
// our emails still has the whole path. Links come from the same system_settings the Getting Started
// checklist reads, so the two cannot drift. A missing link is said out loud, never faked.
function buildCourseEmail(name: string, settings: Settings): { subject: string; html: string; text: string } {
  const fn = escapeHtml(firstName(name));
  const trainingUrl = FIELD_COURSE_URL;
  const roadmapUrl = "https://galaxyfinancial.org/agent-portal";
  const slackUrl = settings.community_invite_url;
  const discordUrl = settings.discord_invite_url;
  const callUrl = settings.onboarding_call_scheduling_url;
  const subject = "Your first steps at Galaxy: training videos, Slack, Discord, your call";

  const linkOrAsk = (url: string | null, what: string) =>
    url ? url : `(reply to this email and I'll send you the ${what} link)`;

  const text = [
    `Hey ${fn},`,
    ``,
    SPAM_NOTE_TEXT,
    ``,
    `You're on the team. Here is every first step with its link, in order. Do these today:`,
    ``,
    `Step 1 — Watch the training videos: ${trainingUrl}`,
    `   Sign in with this email address. Go in order: onboarding, scripts, objections, ReadyMode, pipeline, deal posting, underwriting.`,
    `Step 2 — Join the team Slack: ${linkOrAsk(slackUrl, "Slack")}`,
    `   Questions, contracting help and sales wins live there.`,
    `Step 3 — Join the Discord: ${linkOrAsk(discordUrl, "Discord")}`,
    `Step 4 — Book your onboarding call with Sam: ${linkOrAsk(callUrl, "booking")}`,
    `   Already booked? You're set.`,
    `Step 5 — Open your roadmap: ${roadmapUrl}`,
    `   It shows your next unlocked action, and your scripts open once training is passed.`,
    ``,
    `Stuck on any step? Reply to this email. We move fast.`,
    ``,
    `— Sam`,
    `Galaxy Financial`,
  ].join("\n");

  const btn = (url: string, label: string, bg: string) =>
    `<a href="${escapeHtml(url)}" style="display:inline-block;margin:4px 8px 4px 0;padding:12px 20px;background:${bg};color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">${label}</a>`;
  const ask = (what: string) => `<em>Reply to this email and I'll send you the ${what} link.</em>`;

  const html = `
  ${SPAM_NOTE_HTML}
<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;line-height:1.55;">
  <p>Hey ${fn},</p>
  <p>You're on the team. Here is every first step with its link, in order. Do these today:</p>
  <p style="margin-top:20px;"><strong>Step 1. Watch the training videos.</strong><br/>
  ${btn(trainingUrl, "Open the training videos", "#0a0a0a")}<br/>
  <span style="color:#444;font-size:14px;">Sign in with this email address. Go in order: onboarding, scripts, objections, ReadyMode, pipeline, deal posting, underwriting.</span></p>
  <p style="margin-top:20px;"><strong>Step 2. Join the team Slack.</strong><br/>
  ${slackUrl ? btn(slackUrl, "Join the Galaxy Slack", "#4A154B") : ask("Slack")}<br/>
  <span style="color:#444;font-size:14px;">Questions, contracting help and sales wins live there.</span></p>
  <p style="margin-top:20px;"><strong>Step 3. Join the Discord.</strong><br/>
  ${discordUrl ? btn(discordUrl, "Join the Discord", "#5865F2") : ask("Discord")}</p>
  <p style="margin-top:20px;"><strong>Step 4. Book your onboarding call with Sam.</strong><br/>
  ${callUrl ? btn(callUrl, "Book my onboarding call", "#0a0a0a") : ask("booking")}<br/>
  <span style="color:#444;font-size:14px;">Already booked? You're set.</span></p>
  <p style="margin-top:20px;"><strong>Step 5. Open your roadmap.</strong><br/>
  <a href="${escapeHtml(roadmapUrl)}">${escapeHtml(roadmapUrl)}</a><br/>
  <span style="color:#444;font-size:14px;">It shows your next unlocked action, and your scripts open once training is passed.</span></p>
  <p style="margin-top:24px;">Stuck on any step? Reply to this email. We move fast.</p>
  <p style="margin-top:24px;">— Sam<br/>Galaxy Financial</p>
</body></html>`.trim();

  return { subject, html, text };
}

// Slack is the team workspace. Discord was removed from the agent journey (owner directive
// 2026-10-05); this email never links to it.
function buildCommunityEmail(name: string, communityUrl: string | null): { subject: string; html: string; text: string } {
  const fn = escapeHtml(firstName(name));
  const url = communityUrl ? escapeHtml(communityUrl) : null;
  const subject = "Join the Galaxy Slack — your team access";

  const linkLine = url
    ? `Join here: ${communityUrl}`
    : `Reply to this email and I'll send you the invite link directly.`;

  const text = [
    `Hey ${fn},`,
    ``,
    linkLine,
    ``,
    `Slack is your primary team hub for next steps, contracting support, training, and sales wins.`,
    `Join now so your onboarding team can keep you moving.`,
    `Then open your Galaxy account roadmap: https://galaxyfinancial.org/agent-portal`,
    ``,
    `See you there.`,
    ``,
    `— Sam`,
    `Galaxy Financial`,
  ].join("\n");

  const ctaHtml = url
    ? `<p><a href="${url}" style="display:inline-block;padding:12px 20px;background:#4A154B;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Join the Galaxy Slack</a></p>`
    : `<p>Reply to this email and I'll send you the invite link directly.</p>`;

  const html = `
<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;line-height:1.55;">
  <p>Hey ${fn},</p>
  ${ctaHtml}
  <p>Slack is your <strong>primary team hub</strong> for next steps, contracting support, training, and sales wins. Join now so your onboarding team can keep you moving.</p>
  <p><strong>Next:</strong> <a href="https://galaxyfinancial.org/agent-portal">open your Galaxy account roadmap</a>, confirm your profile, and complete the action shown as current.</p>
  <p>See you there.</p>
  <p style="margin-top:24px;">— Sam<br/>Galaxy Financial</p>
</body></html>`.trim();

  return { subject, html, text };
}

// Sent once per packet version after hire + every REQUIRED module passed (fn_enqueue_scripts_packet,
// evaluated from committed rows by triggers on onboarding_progress and agents). The email carries a
// link, never script bodies: the packet is served in-app to signed-in agents.
function buildScriptsPacketEmail(name: string): { subject: string; html: string; text: string } {
  const fn = escapeHtml(firstName(name));
  const url = "https://galaxyfinancial.org/dashboard/scripts";
  const subject = "Your Galaxy scripts are unlocked";
  const text = [
    `Hey ${firstName(name)},`,
    ``,
    `You finished your required training, so your approved scripts and call resources are unlocked.`,
    `Open them here (sign in first): ${url}`,
    ``,
    `Run them word for word on your first appointments, then bring questions to your manager.`,
    ``,
    `— Sam`,
    `Galaxy Financial`,
  ].join("\n");
  const html = `
<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;line-height:1.55;">
  <p>Hey ${fn},</p>
  <p>You finished your required training, so your approved scripts and call resources are unlocked.</p>
  <p><a href="${url}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Open my scripts</a></p>
  <p>Run them word for word on your first appointments, then bring questions to your manager.</p>
  <p style="margin-top:24px;">— Sam<br/>Galaxy Financial</p>
</body></html>`.trim();
  return { subject, html, text };
}

function buildOnboardingCallEmail(name: string, bookingUrl: string): { subject: string; html: string; text: string } {
  const fn = escapeHtml(firstName(name));
  const url = escapeHtml(bookingUrl);
  const subject = "Book your Galaxy onboarding call";

  const text = [
    `Hey ${fn},`,
    ``,
    `You're licensed and you're in. Next step is your 30-minute onboarding call.`,
    ``,
    `Pick a time here: ${bookingUrl}`,
    ``,
    `Come with your NPN and your contracting login. We set up your systems, walk your first-week plan, and get you into the 10:00 AM Central huddle.`,
    ``,
    `— Sam`,
    `Galaxy Financial`,
  ].join("\n");

  const html = `
<!doctype html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;line-height:1.55;">
  <p>Hey ${fn},</p>
  <p>You're licensed and you're in. Next step is your <strong>30-minute onboarding call</strong>.</p>
  <p><a href="${url}" style="display:inline-block;padding:12px 20px;background:#0a0a0a;color:#EDB81D;text-decoration:none;border-radius:6px;font-weight:600;">Book your onboarding call</a></p>
  <p>Come with your NPN and your contracting login. We set up your systems, walk your first-week plan, and get you into the 10:00 AM Central huddle.</p>
  <p style="margin-top:24px;">— Sam<br/>Galaxy Financial</p>
</body></html>`.trim();

  return { subject, html, text };
}

interface ResendResult {
  ok: boolean;
  id: string | null;
  error: string | null;
}

async function sendViaResend(
  apiKey: string,
  from: string,
  to: string,
  subject: string,
  html: string,
  text: string,
  idempotencyKey?: string,
): Promise<ResendResult> {
  // Clean the copy once, at the only place it leaves this function (the same
  // boundary _shared/email.ts::sendEmail() uses). The raw em/en-dash and smart
  // quotes are the loudest "a model wrote this" tell, and these mails reach real
  // hires. humanize() is idempotent. The idempotency key above is built from the
  // queue row, never from the subject, so retry dedupe is unchanged.
  const safeSubject = humanize(subject);
  const safeHtml = humanize(html);
  const safeText = humanize(text);
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: safeSubject,
        html: safeHtml,
        text: safeText,
        reply_to: "info@kingofsales.net",
      }),
    });
  } catch (err) {
    return { ok: false, id: null, error: `fetch failed: ${String(err)}` };
  }

  const bodyText = await res.text();

  // No fake success — reject HTML masquerade.
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return {
      ok: false,
      id: null,
      error: `non-JSON response (status=${res.status}, content-type=${contentType}, body_snippet=${bodyText.slice(0, 200)})`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, id: null, error: `JSON parse failed: ${bodyText.slice(0, 200)}` };
  }

  if (!res.ok) {
    const msg = (parsed && typeof parsed === "object" && "message" in parsed)
      ? String((parsed as { message: unknown }).message)
      : `status ${res.status}`;
    return { ok: false, id: null, error: `resend error: ${msg}` };
  }

  const id =
    (parsed && typeof parsed === "object" && "id" in parsed && typeof (parsed as { id: unknown }).id === "string")
      ? (parsed as { id: string }).id
      : null;

  if (!id) {
    return { ok: false, id: null, error: `resend 200 but no data.id (body=${bodyText.slice(0, 200)})` };
  }

  return { ok: true, id, error: null };
}

interface ProcessResult {
  dry_run: boolean;
  processed: number;
  sent: number;
  failed: number;
  skipped_no_email: number;
  skipped_wrong_cohort: number;
  skipped_booking_exists: number;
  skipped_retired_channel: number;
  skipped_superseded: number;
  skipped_refused: number;
  errors: Array<{ queue_id: string; agent_id: string; kind: string; error: string }>;
  // dry_run only: one line per row, ids and kinds, never contact details.
  decisions: Array<{ queue_id: string; kind: string; decision: string }>;
}

// Outbox statuses (outbox_events_status_check) that mean the Slack invite is
// delivered or on its way. dead_letter / manual_action_required / failed leave
// this email as the fallback.
const LIVE_OUTBOX_STATUSES = ["pending", "processing", "delivered"];
const SLACK_DEDUPE_WINDOW_MS = 14 * 24 * 3600 * 1000;

async function drainQueue(sb: any, settings: Settings, dryRun: boolean): Promise<ProcessResult> {
  const result: ProcessResult = {
    dry_run: dryRun, processed: 0, sent: 0, failed: 0, skipped_no_email: 0, skipped_wrong_cohort: 0,
    skipped_booking_exists: 0, skipped_retired_channel: 0, skipped_superseded: 0, skipped_refused: 0, errors: [], decisions: [],
  };

  if (!settings.resend_api_key && !dryRun) {
    throw new Error("Missing RESEND_API_KEY (env or system_settings.resend_api_key).");
  }

  // Live: atomic claim (SKIP LOCKED + 10-minute lease). Dry run: read-only preview.
  let rows: QueueRow[] = [];
  if (dryRun) {
    const { data, error } = await sb
      .from("agent_onboarding_queue")
      .select("id, agent_id, email_kind, attempt_count, meta, created_at")
      .is("sent_at", null)
      .lt("attempt_count", 5)
      .lte("target_send_at", new Date().toISOString())
      .order("target_send_at", { ascending: true })
      .limit(50);
    if (error) throw new Error(`queue preview failed: ${error.message}`);
    rows = (data ?? []) as QueueRow[];
  } else {
    const { data, error } = await sb.rpc("claim_onboarding_queue_batch", { p_limit: 50 });
    if (error) throw new Error(`queue claim failed: ${error.message}`);
    rows = (data ?? []) as QueueRow[];
  }
  result.processed = rows.length;

  // Every write goes through here so a dry run cannot touch the queue.
  const patch = async (row: QueueRow, values: Record<string, unknown>, decision: string) => {
    if (dryRun) {
      result.decisions.push({ queue_id: row.id, kind: row.email_kind, decision });
      return;
    }
    await sb.from("agent_onboarding_queue").update(values).eq("id", row.id);
  };

  for (const row of rows) {
    // Preserve old delivery receipts, but make the retired messaging-channel
    // kind terminal and unsendable. sent_at remains null: nothing is claimed.
    if (row.email_kind === "hired_whatsapp") {
      await patch(row, { attempt_count: 5, last_error: "retired_channel: use Slack onboarding" }, "skip:retired_channel");
      result.skipped_retired_channel += 1;
      continue;
    }

    // Fetch agent + contact for each row (small N, simpler than batch join).
    // Agent creation has three legitimate shapes in production:
    //   1) profile_id points directly at profiles.id,
    //   2) user_id resolves through profiles.user_id,
    //   3) a pre-account hire only has source_application_id.
    // Requiring user_id dropped valid new hires from onboarding.
    const { data: agentRow } = await sb
      .from("agents")
      .select("id, user_id, profile_id, source_application_id, display_name, agent_code, license_status, status, is_deactivated, is_inactive, created_at")
      .eq("id", row.agent_id)
      .maybeSingle();

    if (!agentRow) {
      await patch(row, { attempt_count: row.attempt_count + 1, last_error: "agent missing" }, "fail:agent_missing");
      result.failed += 1;
      result.errors.push({ queue_id: row.id, agent_id: row.agent_id, kind: row.email_kind, error: "agent missing" });
      continue;
    }

    if (agentRow.status !== "active" || agentRow.is_deactivated || agentRow.is_inactive) {
      await patch(row, { attempt_count: 5, last_error: `terminal_inactive_agent: status=${agentRow.status ?? "null"}` }, "skip:inactive_agent");
      result.skipped_wrong_cohort += 1;
      continue;
    }

    // SLACK-7 (WP6): two senders deliver the same Slack invite. The outbox
    // event (recruiting.slack_invite_requested) re-checks eligibility at send
    // time, so when it exists for this hire the legacy 'discord'-kind email is
    // retired instead of sent. Scoped to rows enqueued in the last 14 days, so
    // an admin "resend" on an older row still goes out.
    if (row.email_kind === "discord") {
      const enqueuedMs = row.created_at ? Date.parse(row.created_at) : NaN;
      if (Number.isFinite(enqueuedMs) && Date.now() - enqueuedMs < SLACK_DEDUPE_WINDOW_MS) {
        const { data: outbox, error: outboxErr } = await sb
          .from("outbox_events")
          .select("id, status")
          .eq("aggregate_type", "agent")
          .eq("aggregate_id", row.agent_id)
          .eq("event_type", "recruiting.slack_invite_requested")
          .in("status", LIVE_OUTBOX_STATUSES)
          .limit(1);
        // A failed lookup sends anyway: this dedupe removes noise, it must
        // never be the reason a hire gets no Slack invite.
        if (!outboxErr && Array.isArray(outbox) && outbox.length > 0) {
          await patch(row, {
            attempt_count: 5,
            last_error: `superseded_by_outbox_slack_invite: outbox_events ${outbox[0].id} (${outbox[0].status})`,
          }, "skip:superseded_by_outbox_slack_invite");
          result.skipped_superseded += 1;
          continue;
        }
      }
    }

    let profile: { email?: string | null; full_name?: string | null } | null = null;
    if (agentRow.profile_id) {
      const { data } = await sb.from("profiles").select("email, full_name").eq("id", agentRow.profile_id).maybeSingle();
      profile = data;
    }
    if (!profile?.email && agentRow.user_id) {
      const { data } = await sb.from("profiles").select("email, full_name").eq("user_id", agentRow.user_id).maybeSingle();
      profile = data ?? profile;
    }

    let application: { email?: string | null; first_name?: string | null; last_name?: string | null } | null = null;
    if (!profile?.email && agentRow.source_application_id) {
      const { data } = await sb
        .from("applications")
        .select("email, first_name, last_name")
        .eq("id", agentRow.source_application_id)
        .maybeSingle();
      application = data;
    }

    let authEmail: string | null = null;
    if (!profile?.email && !application?.email && agentRow.user_id) {
      const { data } = await sb.auth.admin.getUserById(agentRow.user_id);
      authEmail = data?.user?.email ?? null;
    }

    const email = (profile?.email ?? application?.email ?? authEmail ?? "").trim();
    if (!email) {
      await patch(row, { attempt_count: row.attempt_count + 1, last_error: "profile email missing" }, "skip:no_email");
      result.skipped_no_email += 1;
      continue;
    }

    const applicationName = [application?.first_name, application?.last_name].filter(Boolean).join(" ").trim();
    const name = profile?.full_name || applicationName || agentRow.display_name || null;

    // Cohort guard: course / community / onboarding-call are HIRED-cohort emails.
    // They must only fire for agents whose license_status = 'licensed'.
    // Anything else (NULL / 'unlicensed' / etc.) means the agent shouldn't
    // be in the hired chain yet — skip and record. Prospect cohort is
    // handled by the applicant onboarding path, not this queue.
    const licenseStatus = (agentRow?.license_status ?? "").toString().toLowerCase();
    const isLicensed = licenseStatus === "licensed";

    // MP-357: 'discord' left this list deliberately. Sam put the unlicensed
    // cohort IN Slack — "if they're unlicensed I want them in the Slack" — so
    // the community invite is now correct for everyone. 'course',
    // 'onboarding_call' and its reminders still require a licence: the sales
    // course is the wrong material pre-licence, and the onboarding call is the
    // licensed-hire call. 'get_licensed' is the inverse and is gated just below.
    if (
      (row.email_kind === "course" || row.email_kind === "onboarding_call" || row.email_kind === "scripts_packet" ||
        isReminderKind(row.email_kind)) &&
      !isLicensed
    ) {
      await patch(row, {
        attempt_count: row.attempt_count + 1,
        last_error: `skipped_wrong_cohort: license_status=${licenseStatus || "null"} but email_kind=${row.email_kind} requires licensed`,
      }, "skip:wrong_cohort");
      result.skipped_wrong_cohort += 1;
      continue;
    }

    if (row.email_kind === "get_licensed" && isLicensed) {
      // They got licensed between enqueue and drain. Not a failure — the email
      // is simply no longer true, so retire it rather than send stale advice.
      await patch(row, { attempt_count: 5, last_error: "skipped_no_longer_needed: agent is now licensed" }, "skip:no_longer_needed");
      result.skipped_wrong_cohort += 1;
      continue;
    }

    // WP6 reminders are forward-only: re-check the cutoff and the 30-day
    // window at send time, independent of the sweep that enqueued them.
    if (isReminderKind(row.email_kind)) {
      const verdict = reminderEligibleAtSend(agentRow.created_at, settings.reminder_cutoff_ms, Date.now());
      if (!verdict.ok) {
        await patch(row, { attempt_count: 5, last_error: `skipped_${verdict.reason}: WP6 reminders are forward-only and end at day 30` }, `skip:${verdict.reason}`);
        result.skipped_wrong_cohort += 1;
        continue;
      }
    }

    // Suppressed or non-routable address: refuse before anything external happens (including
    // minting a Calendly link below) and record why. Terminal: a hard bounce does not clear by
    // retrying hourly; the fix is a corrected address. See refusal.ts.
    const refusal = await refusalFor(email);
    if (refusal) {
      await patch(row, { attempt_count: 5, last_error: `refused_${refusal.name}: ${refusal.message}` }, `skip:refused_${refusal.name}`);
      result.skipped_refused += 1;
      continue;
    }

    let built: { subject: string; html: string; text: string };
    let meta: Record<string, unknown> | null = null;
    if (row.email_kind === "get_licensed") {
      built = buildGetLicensedEmail(name ?? "", settings.onboarding_call_scheduling_url ?? null);
    } else if (row.email_kind === "course") {
      built = buildCourseEmail(name ?? "", settings);
    } else if (row.email_kind === "scripts_packet") {
      built = buildScriptsPacketEmail(name ?? "");
      meta = { packet_version: (row.meta as Record<string, unknown> | null)?.packet_version ?? null };
    } else if (row.email_kind === "onboarding_call" || isReminderKind(row.email_kind)) {
      // Lane 3 (2026-08-26): ONE booking link per send. Re-check the calendar
      // at send time — a hire who booked between enqueue and drain must not be
      // asked to book again (this is also what stops the WP6 reminders).
      const { data: existingBooking, error: bookingErr } = await sb.rpc("fn_agent_onboarding_call_booking", { p_agent_id: row.agent_id });
      if (bookingErr) {
        await patch(row, { attempt_count: row.attempt_count + 1, last_error: `booking lookup failed: ${bookingErr.message}` }, "fail:booking_lookup");
        result.failed += 1;
        result.errors.push({ queue_id: row.id, agent_id: row.agent_id, kind: row.email_kind, error: `booking lookup failed: ${bookingErr.message}` });
        continue;
      }
      if (existingBooking) {
        await patch(row, { attempt_count: 5, last_error: `skipped_booking_exists: interview_events ${String(existingBooking)}` }, "skip:booking_exists");
        result.skipped_booking_exists += 1;
        continue;
      }
      if (dryRun) {
        // Minting a Calendly link is an external write; a preview stops here.
        result.decisions.push({ queue_id: row.id, kind: row.email_kind, decision: "would_send (link minted at send time)" });
        continue;
      }
      const link = await resolveOnboardingBookingLink(settings);
      if (!link) {
        await patch(row, { attempt_count: row.attempt_count + 1, last_error: "no onboarding booking link: set system_settings.onboarding_call_scheduling_url" }, "fail:no_link");
        result.failed += 1;
        result.errors.push({ queue_id: row.id, agent_id: row.agent_id, kind: row.email_kind, error: "no onboarding booking link configured" });
        continue;
      }
      built = isReminderKind(row.email_kind)
        ? buildOnboardingCallReminderEmail(name ?? "", link.url, row.email_kind)
        : buildOnboardingCallEmail(name ?? "", link.url);
      meta = { booking_url: link.url, link_kind: link.kind, link_error: link.error };
    } else {
      built = buildCommunityEmail(name ?? "", settings.community_invite_url);
    }

    if (dryRun) {
      result.decisions.push({ queue_id: row.id, kind: row.email_kind, decision: "would_send" });
      continue;
    }

    // The legacy `discord` queue kind now delivers the primary Slack invite.
    // An email without an invite link is still useful (asks them to
    // reply for the link), so we still send. If we ever want to gate it,
    // flip this comment to an early skip.
    const sendResult = await sendViaResend(
      settings.resend_api_key as string,
      settings.from_address,
      email,
      built.subject,
      built.html,
      built.text,
      // One key per queue row keeps an hourly retry from double-sending. An admin re-send (sent_at reset) must
      // carry meta.resend_nonce, or Resend refuses the changed body under the 24h-old key (seen 2026-11-27).
      `agent-onboarding-queue:${row.id}` +
        (typeof row.meta?.resend_nonce === "string" && row.meta.resend_nonce ? `:${row.meta.resend_nonce}` : ""),
    );

    if (sendResult.ok) {
      await sb
        .from("agent_onboarding_queue")
        .update({
          sent_at: new Date().toISOString(),
          resend_message_id: sendResult.id,
          last_error: null,
          ...(meta ? { meta: { ...(row.meta ?? {}), ...meta } } : {}),
        })
        .eq("id", row.id);
      result.sent += 1;
    } else {
      await sb
        .from("agent_onboarding_queue")
        .update({
          attempt_count: row.attempt_count + 1,
          last_error: sendResult.error,
        })
        .eq("id", row.id);
      result.failed += 1;
      result.errors.push({
        queue_id: row.id,
        agent_id: row.agent_id,
        kind: row.email_kind,
        error: sendResult.error ?? "unknown",
      });
    }
  }

  return result;
}

serve(async (req: Request): Promise<Response> => {
  const denied = await workspaceDenial(req);
  if (denied) return denied;
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const presented = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const botToken = (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim();
  let authorized = tokenMatches(presented, SERVICE_ROLE) || tokenMatches(presented, botToken);
  if (!authorized && presented) {
    // 2026-09-07: the four dashboard "resend onboarding email" buttons invoke this
    // with the operator's session JWT and always got 401 — the queue row was
    // upserted, the email went out on the next cron, and the operator was told
    // it failed and pressed again. Accept an admin/manager session as a caller.
    try {
      const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", { global: { headers: { Authorization: `Bearer ${presented}` } } });
      const { data: who } = await asUser.auth.getUser(presented);
      if (who?.user?.id) {
        const svc = createClient(SUPABASE_URL, SERVICE_ROLE);
        const { data: roles } = await svc.from("user_roles").select("role").eq("user_id", who.user.id).in("role", ["admin", "manager"]);
        authorized = Array.isArray(roles) && roles.length > 0;
      }
    } catch (e) {
      console.warn("session auth check failed, falling through to 401:", (e as Error)?.message);
    }
  }
  if (!authorized) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let dryRun = false;
  try {
    const body = await req.json();
    dryRun = body?.dry_run === true;
  } catch (_e) {
    dryRun = false; // empty body = live drain (what the cron sends)
  }

  try {
    const sb = createClient(SUPABASE_URL, SERVICE_ROLE);
    const settings = await loadSettings(sb);
    const result = await drainQueue(sb, settings, dryRun);

    return new Response(
      JSON.stringify({
        ok: true,
        timestamp: new Date().toISOString(),
        ...result,
        config: {
          community_invite_url_present: Boolean(settings.community_invite_url),
          discord_invite_url_present: Boolean(settings.discord_invite_url),
          from_address: settings.from_address,
          reminder_cutoff_set: settings.reminder_cutoff_ms !== null,
        },
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
