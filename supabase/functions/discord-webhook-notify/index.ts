/**
 * discord-webhook-notify — v3
 *
 * Events:
 *  1. new_application   — state only (anonymous since WP7; never a name)
 *  2. agent_activated   — agent_name, hired_by, referred_by?, @instagram?
 *  3. deal_closed       — agent_name, aop, product_type, @instagram?
 *  4. streak_7day       — agent_name, streak_days, @instagram?
 *  5. deal_milestone    — agent_name, tier (25K/40K/75K/100K), mtd_alp, @instagram?
 *  6. daily_leaderboard — entries[{rank,name,aop,instagram?}], date_label
 *  7. weekly_leaderboard— entries[{rank,name,weekly_alp,instagram?}], week_range
 *  8. pipeline_leaderboard — stage_counts, fastest[], completion_rates[]
 */

import { workspaceDenial } from "../_shared/workspace-access.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { corsHeaders } from "../_shared/cors.ts";
import {
  canPostToDiscord,
  isDiscordWebhookUrl,
  resolveDiscordWebhook,
  type DiscordAudience,
} from "../_shared/apex.ts";
import { leaderboardAward } from "../apex-outbox-dispatcher/leaderboard-score.ts";
import { discordDealBoard } from "../apex-outbox-dispatcher/daily-deal-board.ts";
import { sendToDiscord, WebhookDeadError } from "./send.ts";
import { DiscordReceiptMissingError } from "../_shared/discord-message-receipt.ts";

// ─── Discord embed colors ─────────────────────────────────────────────────────
const CLR = {
  blue:    0x3b82f6,
  green:   0x10b981,
  gold:    0xf59e0b,
  orange:  0xf97316,
  purple:  0x8b5cf6,
  cyan:    0x06b6d4,
  emerald: 0x059669,
  diamond: 0xa855f7,
} as const;

// ─── Milestone tiers ──────────────────────────────────────────────────────────
const MILESTONE_LABEL: Record<number, string> = {
  25_000:  "🥈 $25K Club",
  40_000:  "🥇 $40K Club",
  75_000:  "💎 $75K Elite",
  100_000: "👑 $100K Legend",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmt$(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000)     return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toLocaleString()}`;
}

function ig(handle: string | null | undefined): string {
  if (!handle) return "";
  const h = handle.replace(/^@/, "").trim();
  return h ? ` @${h}` : "";
}

function productLabel(raw: string | null | undefined): string {
  if (!raw) return "Life Insurance";
  const u = raw.toUpperCase();
  if (u.includes("IUL") || u.includes("INDEX")) return "IUL";
  if (u.includes("WHOLE") || u.includes(" WL"))  return "Whole Life";
  if (u.includes("TERM"))                         return "Term Life";
  return raw.length > 20 ? raw.slice(0, 20) + "…" : raw;
}

const RANK_MEDALS = ["🥇", "🥈", "🥉"];
function rankEmoji(i: number): string {
  return i < 3 ? RANK_MEDALS[i] : `${i + 1}.`;
}

// WP7 (2026-11-10): candidate information is Sam-only (2026-09-26 rule). The
// new_application embed below is anonymous: no name, no Instagram handle. Its
// only trigger (trg_application_discord) was dropped; the admin test ping in
// IntegrationsSettings still uses it.
const RECRUITING_EVENTS = new Set(["agent_activated", "pipeline_leaderboard", "licensing_milestone"]);

function getDiscordAudience(eventType: string): DiscordAudience {
  return RECRUITING_EVENTS.has(eventType) ? "recruiting" : "production";
}

// ─── Failure trace ────────────────────────────────────────────────────────────
// A swallowed announce failure is the same class of leak as the 465 fake-success
// InsuraCloud sync rows: Discord goes quiet and nothing anywhere says why. Write
// the miss to error_logs (same shape readymode-webhook uses) so it leaves a
// trace. Best-effort by design — the logging itself must never fail a request.
async function logAnnounceFailure(
  supabase: SupabaseClient<any, any, any>,
  message: string,
): Promise<void> {
  console.error(`[discord-webhook-notify] ${message}`);
  try {
    await supabase.from("error_logs").insert({
      url: "edge:discord-webhook-notify",
      error_message: message.slice(0, 2000),
    });
  } catch (logErr) {
    console.error(`[discord-webhook-notify] error_logs insert failed: ${String(logErr)}`);
  }
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
// Tokens that identify a trusted internal caller. Verified caller inventory
// (2026-07-25) — every one of these keeps working under the gate below:
//   • DB triggers → public.run_automation_job → Bearer system_settings.service_role_key
//   • supabase/functions/post-deal → Bearer SUPABASE_SERVICE_ROLE_KEY (env)
//   • src/** supabase.functions.invoke → Bearer user session JWT (handled separately)
// The anon key is deliberately excluded: it ships inside the browser bundle, so
// accepting it would be the same as no gate at all.
async function resolveValidTokens(sb: SupabaseClient<any, any, any>): Promise<string[]> {
  const tokens: string[] = [];
  const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") ?? "").trim();
  const push = (v: string | null | undefined) => {
    const t = (v ?? "").trim();
    if (t.length > 16 && t !== anonKey && !tokens.includes(t)) tokens.push(t);
  };
  push(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
  push(Deno.env.get("APEX_BOT_TOKEN"));
  try {
    const { data } = await sb
      .from("system_settings")
      .select("key, value")
      .in("key", ["service_role_key", "apex_bot_token"]);
    for (const row of (data ?? []) as { key: string; value: string | null }[]) push(row.value);
  } catch (err) {
    // Env tokens above still gate the request; log so a silent settings-read
    // failure can't be mistaken for "no trusted callers configured".
    console.error(`[discord-webhook-notify] system_settings token read failed: ${String(err)}`);
  }
  return tokens;
}

// ─── Embed builders ───────────────────────────────────────────────────────────

function embedNewApplication(d: Record<string, unknown>) {
  // Anonymous on purpose: the old embed printed "First Last @handle" under a
  // footer claiming "No personal information shared".
  const state = typeof d.state === "string" && /^[A-Z]{2}$/.test(d.state) ? d.state : null;
  return {
    embeds: [{
      title:       "🌱 New Growth — Application In",
      description: `A new application just came in${state ? ` from **${state}**` : ""}. The team is growing — invite someone who should build with us.`,
      color:       CLR.blue,
      footer:      { text: "Names and contact details are never posted here" },
      timestamp:   new Date().toISOString(),
    }],
  };
}

function embedAgentActivated(d: Record<string, unknown>) {
  const name     = (d.agent_name as string) || "New Agent";
  const hiredBy  = (d.hired_by as string)   || "Sam";
  const referral = d.referred_by as string | null;
  const insta    = ig(d.instagram as string);

  const fields: {name:string;value:string;inline:boolean}[] = [
    { name: "Hired By",   value: hiredBy,               inline: true },
    { name: "Start Date", value: (d.start_date as string) || "Today", inline: true },
  ];
  if (referral) fields.push({ name: "Referred By", value: referral, inline: true });

  return {
    embeds: [{
      title:       "🚀 New Agent Activated",
      description: `**${name}${insta}** is officially on the team!`,
      color:       CLR.green,
      fields,
      timestamp:   new Date().toISOString(),
    }],
  };
}

// MP-337 — XCEL / licensing milestone hype post (Sam: "trigger hype broadcast to
// Slack #apex-licensing-milestones and Discord"). Reads candidate_name,
// milestone_type, state, exam_date. Never the candidate's phone/email.
const MILESTONE_COPY: Record<string, { title: string; line: string }> = {
  enrolled_course:       { title: "📚 Pre-licensing course started",  line: "just enrolled in the pre-licensing course" },
  course_halfway:        { title: "⚡ Halfway through the course",     line: "is 50%+ through the pre-licensing course — keep pushing" },
  completed_course:      { title: "🎓 Course complete",                line: "finished the pre-licensing course — exam next" },
  scheduled_exam:        { title: "📅 State exam scheduled",           line: "booked the state exam" },
  passed_exam:           { title: "🏆 PASSED the state exam",          line: "passed the state exam — license incoming" },
  fingerprints_submitted:{ title: "🖐️ Fingerprints submitted",         line: "submitted fingerprints — last step before the license" },
  license_issued:        { title: "🔥 LICENSED",                       line: "is officially licensed. Let's go." },
};

function embedLicensingMilestone(d: Record<string, unknown>) {
  const name  = (d.candidate_name as string) || "A future agent";
  const type  = String(d.milestone_type ?? "");
  const copy  = MILESTONE_COPY[type] ?? { title: "🎯 Licensing milestone", line: `hit a licensing milestone (${type || "update"})` };
  const state = (d.state as string) || null;
  const exam  = (d.exam_date as string) || null;
  const fields: {name:string;value:string;inline:boolean}[] = [];
  if (state) fields.push({ name: "State", value: state, inline: true });
  if (exam)  fields.push({ name: "Exam date", value: exam, inline: true });
  return {
    embeds: [{
      title:       copy.title,
      description: `**${name}** ${copy.line}.`,
      color:       type === "license_issued" || type === "passed_exam" ? CLR.gold : CLR.blue,
      fields,
      timestamp:   new Date().toISOString(),
    }],
  };
}

function embedDealClosed(d: Record<string, unknown>) {
  const name    = (d.agent_name as string) || "Agent";
  const aop     = Number(d.aop) || 0;
  const product = productLabel(d.product_type as string);
  const insta   = ig(d.instagram as string);
  const photo   = (d.photo_url as string) || null;
  // Carrier is already sent in the payload (apex-outbox-dispatcher, native + external
  // deal paths); surface it in the embed so the chat shows which carrier the deal is with.
  const carrier = ((d.carrier ?? d.carrier_name) as string) || "";

  return {
    embeds: [{
      title:       "💰 Deal Closed!",
      description: `**${name}${insta}** closed a **${product}** deal`,
      color:       CLR.gold,
      // PL-AVATAR: Sam's complaint — "people post deals and don't get their picture inside their chat".
      // Discord embed now includes the agent thumbnail when agents.photo_url is set.
      ...(photo ? { thumbnail: { url: photo } } : {}),
      fields: [
        { name: "ALP", value: fmt$(aop), inline: true },
        { name: "Product",        value: product,     inline: true },
        ...(carrier ? [{ name: "Carrier", value: carrier, inline: true }] : []),
      ],
      timestamp: new Date().toISOString(),
    }],
  };
}

function embedStreak7Day(d: Record<string, unknown>) {
  const name  = (d.agent_name as string) || "Agent";
  const days  = Number(d.streak_days) || 7;
  const insta = ig(d.instagram as string);
  const photo = (d.photo_url as string) || null;
  const fires = "🔥".repeat(Math.min(days, 7));

  return {
    embeds: [{
      title:       `${fires} 7-Day Activity Streak!`,
      description: `**${name}${insta}** has logged production for **${days} consecutive days**`,
      color:       CLR.orange,
      ...(photo ? { thumbnail: { url: photo } } : {}),
      fields: [
        { name: "Streak", value: `${days} days`, inline: true },
      ],
      timestamp: new Date().toISOString(),
    }],
  };
}

function embedDealMilestone(d: Record<string, unknown>) {
  const name  = (d.agent_name as string) || "Agent";
  const tier  = Number(d.tier) || 25_000;
  const mtd   = Number(d.mtd_alp) || tier;
  const insta = ig(d.instagram as string);
  const photo = (d.photo_url as string) || null;
  const label = MILESTONE_LABEL[tier] ?? `$${(tier / 1000).toFixed(0)}K Milestone`;

  return {
    embeds: [{
      title:       `${label} — Monthly Milestone!`,
      description: `**${name}${insta}** just crossed **${fmt$(tier)}** in monthly production!`,
      color:       tier >= 100_000 ? CLR.diamond : tier >= 75_000 ? CLR.purple : CLR.gold,
      ...(photo ? { thumbnail: { url: photo } } : {}),
      fields: [
        { name: "MTD Production", value: fmt$(mtd), inline: true },
        { name: "Tier Unlocked",  value: label,     inline: true },
      ],
      timestamp: new Date().toISOString(),
    }],
  };
}

function embedRecruitingMilestone(d: Record<string, unknown>) {
  // A recruiting milestone is about the RECRUITER. It deliberately carries no
  // candidate names — publishing who was hired would put a roster into a chat
  // channel, the same class as the client-PII leak closed in the deal feed.
  const name  = (d.agent_name as string) || "An agent";
  const badge = (d.badge as string) || "MILESTONE";
  const hires = Number(d.hires) || 0;
  const period = String(d.period ?? "month") === "day" ? "today" : "this month";
  const photo = (d.photo_url as string) || null;

  return {
    embeds: [{
      title:       `🏆 ${badge}`,
      description: `**${name}** ${hires === 1 ? "hired 1 agent" : `hired ${hires} agents`} ${period}`,
      color:       CLR.purple,
      ...(photo ? { thumbnail: { url: photo } } : {}),
      fields: [
        { name: "Hires", value: String(hires), inline: true },
        { name: "Period", value: period === "today" ? "Today" : "Month to date", inline: true },
      ],
      timestamp: new Date().toISOString(),
    }],
  };
}

const productionAP = (ap: number | undefined) => typeof ap === "number" && Number.isFinite(ap)
  ? ap.toLocaleString("en-US", { style: "currency", currency: "USD" }) + " AP" : "AP unavailable";

function embedDailyLeaderboard(d: Record<string, unknown>) {
  const entries = (d.entries as Array<{rank:number;name:string;aop:number;instagram?:string}>) || [];
  const date    = (d.date_label as string) || new Date().toLocaleDateString("en-US", { month:"short", day:"numeric" });

  const desc = entries.length === 0
    ? "*No production logged today yet*"
    : entries.map((e, i) =>
        `${rankEmoji(i)} **${e.name}${ig(e.instagram)}** · ${productionAP(e.aop)}`
      ).join("\n");

  return {
    embeds: [{
      title:       `📊 Daily Leaderboard — ${date}`,
      description: desc,
      color:       CLR.blue,
      footer:      { text: leaderboardAward(Number(d.totalAP ?? entries.reduce((sum, e) => sum + Number(e.aop), 0)), Number(d.agentCount ?? entries.length)).summary },
      timestamp:   new Date().toISOString(),
    }],
  };
}

function embedWeeklyLeaderboard(d: Record<string, unknown>) {
  const entries   = (d.entries as Array<{rank:number;name:string;weekly_alp:number;instagram?:string}>) || [];
  const weekRange = (d.week_range as string) || "This Week";

  const desc = entries.length === 0
    ? "*No production logged this week yet*"
    : entries.map((e, i) =>
        `${rankEmoji(i)} **${e.name}${ig(e.instagram)}** · ${productionAP(e.weekly_alp)}`
      ).join("\n");

  return {
    embeds: [{
      title:       `🏆 Weekly Leaderboard — ${weekRange}`,
      description: desc,
      color:       CLR.purple,
      footer:      { text: leaderboardAward(Number(d.totalAP ?? entries.reduce((sum, e) => sum + Number(e.weekly_alp), 0)), Number(d.agentCount ?? entries.length), "week").summary },
      timestamp:   new Date().toISOString(),
    }],
  };
}

function embedPipelineLeaderboard(d: Record<string, unknown>) {
  type StageCount = { label: string; count: number };
  type FastEntry  = { name: string; days: number; instagram?: string };
  type RateEntry  = { manager: string; rate: number; licensed: number; total: number };

  const stages   = (d.stage_counts  as StageCount[]) || [];
  const fastest  = (d.fastest       as FastEntry[])  || [];
  const rates    = (d.completion_rates as RateEntry[]) || [];
  const date     = (d.date_label    as string) || new Date().toLocaleDateString("en-US", { month:"short", day:"numeric" });

  const stageLine = stages.map(s => `${s.label} **${s.count}**`).join("  ·  ");

  const fastLines = fastest.length
    ? fastest.map((e, i) => `${rankEmoji(i)} ${e.name}${ig(e.instagram)} — ${e.days}d`).join("\n")
    : "*No data*";

  const rateLines = rates.length
    ? rates.slice(0, 5).map((e, i) => `${rankEmoji(i)} ${e.manager} — ${e.rate}% (${e.licensed}/${e.total})`).join("\n")
    : "*No data*";

  const fields = [
    { name: "⚡ Fastest to License (MTD)", value: fastLines, inline: false },
    { name: "📈 Manager Completion Rate",  value: rateLines, inline: false },
  ];

  return {
    embeds: [{
      title:       `📋 New Hire Pipeline — ${date}`,
      description: stageLine || "*Pipeline is empty*",
      color:       CLR.cyan,
      fields,
      footer:      { text: "Ranked by activation speed & licensing completion rate · Posted 9pm EST" },
      timestamp:   new Date().toISOString(),
    }],
  };
}

// ─── Build payload ────────────────────────────────────────────────────────────
function buildPayload(event_type: string, details: Record<string, unknown>): Record<string, unknown> | null {
  switch (event_type) {
    case "new_application":      return embedNewApplication(details);
    case "agent_activated":      return embedAgentActivated(details);
    case "licensing_milestone":  return embedLicensingMilestone(details);
    case "deal_closed":          return embedDealClosed(details);
    case "streak_7day":          return embedStreak7Day(details);
    case "deal_milestone":       return embedDealMilestone(details);
    case "recruiting_milestone": return embedRecruitingMilestone(details);
    case "daily_leaderboard":    return embedDailyLeaderboard(details);
    case "weekly_leaderboard":   return embedWeeklyLeaderboard(details);
    case "pipeline_leaderboard": return embedPipelineLeaderboard(details);
    default: return null;
  }
}

// ─── Send to Discord with retry ───────────────────────────────────────────────
// sendToDiscord lives in ./send.ts (WP7) so the dead-webhook path is testable:
// 404/10015 and 401/50027 throw WebhookDeadError after ONE call.

// ─── Resolve webhook URL ──────────────────────────────────────────────────────
async function publishDailyPosters(sb: SupabaseClient, body: Record<string, unknown>) {
  const day = body.production_day;
  const files = body.posters;
  const headers = { ...corsHeaders, "Content-Type": "application/json" };
  const reply = (payload: Record<string, unknown>, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers });
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Array.isArray(files) || files.length < 1 || files.length > 5) {
    return reply({ ok: false, error: "invalid_poster_request" }, 400);
  }
  const attachments: Array<{ name: string; blob: Blob }> = [];
  for (const [index, file] of files.entries()) {
    if (typeof file !== "string" || file.length > 1_400_000 || !file.startsWith("iVBORw0KGgo")) {
      return reply({ ok: false, error: "invalid_png" }, 400);
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(file), char => char.charCodeAt(0));
    } catch {
      return reply({ ok: false, error: "invalid_png" }, 400);
    }
    attachments.push({ name: `galaxy-production-${day}-${index + 1}.png`, blob: new Blob([bytes], { type: "image/png" }) });
  }
  const switchResult = await sb.from("system_settings").select("value").eq("key", "discord_deal_celebrations_enabled").maybeSingle();
  if (switchResult.error) throw switchResult.error;
  if (switchResult.data?.value !== "true") return reply({ ok: false, reason: "paused" });
  const webhook = Deno.env.get("DISCORD_VERIFIED_DEAL_WEBHOOK_URL")?.trim();
  if (!isDiscordWebhookUrl(webhook)) throw new Error("Verified Discord celebrations webhook is not configured");
  const recap = await sb.rpc("production_discord_recap", { p_day: day });
  if (recap.error) throw recap.error;
  const data = recap.data;
  if (!data || !Array.isArray(data.leaders)) throw new Error("Daily production recap unavailable");
  const revising = body.revise_existing === true;
  if (revising && !data.messageId) return reply({ ok: false, reason: "no_confirmed_message" }, 409);
  const team = `Team deals: ${data.teamDeals} · Team production · ${leaderboardAward(data.totalAP, data.leaders.length).amount} recognition total`;
  const ranks = data.leaders.map((person: {name:string;ap:number;deals:number}) =>
    `${person.name.replace(/[\r\n]/g, " ")} · ${person.deals} ${person.deals === 1 ? "deal" : "deals"} · ${productionAP(person.ap)}`);
  const heading = `**Galaxy Financial | Daily production** · ${day}\n${team}`;
  let content = [heading, ...ranks].join("\n");
  if (content.length > 1900) {
    attachments.push({ name: "producer-standings.txt", blob: new Blob([content], { type: "text/plain" }) });
    content = heading + "\nComplete producer standings attached.";
  }
  if (!revising) {
    const claim = await sb.rpc("claim_daily_production_poster", { p_day: day });
    if (claim.error) throw claim.error;
    if (claim.data !== true) return reply({ ok: false, reason: "date_already_claimed_or_invalid" });
  }
  const { messageId } = await sendToDiscord(webhook, {
    username: "Galaxy Financial",
    content,
    allowed_mentions: { parse: [] },
  }, { attachments, editMessageId: revising ? data.messageId : undefined });
  if (revising) return reply({ ok: true, provider_message_id: messageId, producers: ranks.length, team_deals: data.teamDeals, posted_ap: data.totalAP });
  if (!messageId) throw new Error("The production poster has no Discord delivery receipt");
  const receipt = await sb.rpc("finish_daily_production_poster", { p_day: day, p_message: messageId });
  if (receipt.error || receipt.data !== true) throw new Error("Discord delivered the poster, but its receipt was not stored");
  return reply({ ok: true, provider_message_id: messageId });
}

// ─── Main handler ─────────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  const denied = await workspaceDenial(req);
  if (denied) return denied;
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")  ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } }
    );

    // ─── Auth ──
    // This function shipped with verify_jwt=false and no in-code gate, so any
    // stranger could POST a fabricated deal_closed / new_application embed into
    // the live Discord. Gate on identity the same way insuracloud-sync does:
    // accept EITHER a trusted server token (DB triggers via run_automation_job,
    // post-deal, cron) OR a valid Supabase user session JWT (in-app callers via
    // supabase.functions.invoke). OPTIONS is answered above and stays open so
    // CORS preflight and the overseer-bot health probe are unaffected.
    const authHeader = req.headers.get("Authorization") ?? req.headers.get("authorization") ?? "";
    const presented = authHeader.replace(/^Bearer\s+/i, "").trim();
    const validTokens = await resolveValidTokens(supabase);
    let authedAs: "bot" | "user" | null = null;
    if (presented && validTokens.includes(presented)) {
      authedAs = "bot";
    } else if (presented) {
      const { data: userData } = await supabase.auth.getUser(presented);
      if (userData?.user) authedAs = "user";
    }
    if (!authedAs) {
      // readymode-ingest precedent: an unset secret is a 503 (misconfiguration),
      // not a 401 (bad caller), so a blank env never reads as an attacker.
      const misconfigured = validTokens.length === 0;
      if (misconfigured) {
        console.error("[discord-webhook-notify] no trusted server token configured — refusing to post");
      }
      return new Response(
        JSON.stringify({ ok: false, error: misconfigured ? "auth_not_configured" : "unauthorized" }),
        {
          status: misconfigured ? 503 : 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const body        = await req.json();
    const event_type  = body.event_type as string;
    if (event_type === "verified_deal_leaderboard") {
      const reply = (data: Record<string, unknown>, status = 200) => Response.json(data, { status, headers: corsHeaders });
      if (authedAs !== "bot") return reply({ ok: false, error: "forbidden" }, 403);
      if (body.revise_existing === true) {
        const enabled = await supabase.from("system_settings").select("value").eq("key", "discord_deal_celebrations_enabled").maybeSingle();
        if (enabled.error) throw enabled.error;
        if (enabled.data?.value !== "true") return reply({ ok: false, reason: "paused" }, 409);
        const event = await supabase.from("outbox_events").select("id,payload").eq("id", body.production_outbox_id)
          .eq("destination", "discord").eq("event_type", "production.daily_leaderboard").eq("aggregate_type", "production_board").eq("status", "delivered").maybeSingle();
        if (event.error) throw event.error;
        if (!event.data) return reply({ ok: false, error: "no_delivered_board" }, 409);
        const receipt = await supabase.from("delivery_attempts").select("provider_message_id").eq("outbox_event_id", event.data.id)
          .not("provider_message_id", "is", null).order("finished_at", { ascending:false }).limit(1).maybeSingle();
        if (receipt.error) throw receipt.error;
        if (!receipt.data?.provider_message_id) return reply({ ok:false, error:"no_confirmed_message" },409);
        const hook = Deno.env.get("DISCORD_VERIFIED_DEAL_WEBHOOK_URL")?.trim();
        if (!isDiscordWebhookUrl(hook)) throw new Error("Verified Discord celebrations webhook is not configured");
        const { payload, attachments } = discordDealBoard(event.data.payload);
        const { messageId } = await sendToDiscord(hook, payload, { attachments, editMessageId:receipt.data.provider_message_id });
        return reply({ ok:true, provider_message_id:messageId, producer_rows:event.data.payload.leaders.length });
      }
      const { data: board, error } = await supabase.rpc("verified_daily_deal_board", { p_event: body.production_outbox_id });
      if (error) throw error;
      if (!board) return reply({ ok: false, error: "no_verified_board" }, 409);
      const hook = Deno.env.get("DISCORD_VERIFIED_DEAL_WEBHOOK_URL")?.trim();
      if (!isDiscordWebhookUrl(hook)) throw new Error("Verified Discord celebrations webhook is not configured");
      if (!(await canPostToDiscord(supabase, "deal_closed", 1_000, true))) {
        return reply({ ok: false, error: "leaderboard_rate_limited" });
      }
      const { payload, attachments } = discordDealBoard(board);
      try {
        const { messageId } = await sendToDiscord(hook, payload, { attachments });
        if (!messageId) throw new Error("Discord returned no leaderboard receipt");
        return reply({ ok: true, provider_message_id: messageId });
      } catch (err) {
        if (err instanceof WebhookDeadError) return reply({ ok: false, terminal: "webhook_dead", http_status: err.httpStatus, discord_code: err.discordCode });
        throw err;
      }
    }
    if (event_type === "daily_production_poster") {
      if (authedAs !== "bot") return new Response(JSON.stringify({ ok: false, error: "forbidden" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
      return await publishDailyPosters(supabase, body);
    }
    const details     = (body.details ?? {}) as Record<string, unknown>;
    // Agency-owner rule: deal announcements use the primary APEX feed only.
    // Ignore legacy subagency scope requests so no caller can revive the KJ /
    // Vantage deal channel accidentally.
    const deliveryScope = "primary" as const;
    // Merge top-level agent_name into details for convenience
    if (body.agent_name && !details.agent_name) details.agent_name = body.agent_name;

    const payload = buildPayload(event_type, details);
    if (!payload) {
      return new Response(
        JSON.stringify({ error: `Unknown event_type: ${event_type}` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let verifiedProductionWin = false;
    if (authedAs === "bot" && event_type === "deal_closed" && typeof body.production_outbox_id === "string"
        && /^[a-f0-9-]{36}$/i.test(body.production_outbox_id)) {
      const [outbox, setting] = await Promise.all([
        supabase.from("outbox_events").select("aggregate_id,aggregate_type")
          .eq("id", body.production_outbox_id).eq("destination", "discord").eq("event_type", "deal.posted").maybeSingle(),
        supabase.from("system_settings").select("value").eq("key", "discord_deal_celebrations_enabled").maybeSingle(),
      ]);
      verifiedProductionWin = !outbox.error && !setting.error && setting.data?.value === "true"
        && outbox.data?.aggregate_id === details.deal_id
        && ["deal", "external_production_deal"].includes(outbox.data?.aggregate_type ?? "");
    }

    // WP7: the kill switch is checked HERE first so a paused Discord is a
    // distinct, terminal answer ({ok:false, reason:'paused'}) the outbox can
    // record as cancelled_retired, instead of the generic "suppressed" that it
    // retried into a dead letter. Rate-limit suppression keeps its old shape.
    const { data: pausedRow } = await supabase
      .from("system_settings")
      .select("value")
      .eq("key", "discord_notifications_paused")
      .maybeSingle();
    if (String((pausedRow as { value?: string } | null)?.value ?? "").trim().toLowerCase() === "true" && !verifiedProductionWin) {
      return new Response(
        JSON.stringify({ ok: false, suppressed: true, reason: "paused", error: "discord_paused", event_type }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // v26 NO-SPAM RULE · resolveDiscordWebhook throws "DISCORD_SUPPRESSED"
    // when the kill switch is on or rate limit is exceeded. Catch + return
    // ok=false silently — no error to the caller.
    let primaryWebhookUrl: string | null = null;
    let providerMessageId: string | null = null;
    try {
      if (verifiedProductionWin) {
        const webhook = Deno.env.get("DISCORD_VERIFIED_DEAL_WEBHOOK_URL")?.trim();
        if (!isDiscordWebhookUrl(webhook)) throw new Error("Verified Discord celebrations webhook is not configured");
        if (!(await canPostToDiscord(supabase, "deal_closed", 1_000, true))) {
          throw new Error("DISCORD_SUPPRESSED");
        }
        primaryWebhookUrl = webhook;
      } else {
        const audience = getDiscordAudience(event_type);
        primaryWebhookUrl = await resolveDiscordWebhook(
          supabase,
          audience,
          event_type === "deal_closed" ? "deal_closed" : audience,
          event_type === "deal_closed" ? 1_000 : 5,
        );
      }
    } catch (err: any) {
      if (err?.message === "DISCORD_SUPPRESSED") {
        return new Response(
          JSON.stringify({ ok: true, suppressed: true, reason: "rate_limited", event_type, delivery_scope: deliveryScope }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      throw err;
    }
    try {
      providerMessageId = (await sendToDiscord(primaryWebhookUrl, payload)).messageId;
    } catch (err) {
      if (err instanceof WebhookDeadError) {
        // 200 on purpose: the request was valid and the answer is final. The
        // outbox records skipped_destination_dead and never retries it.
        await logAnnounceFailure(supabase, `webhook dead for ${event_type}: ${err.message}`);
        return new Response(
          JSON.stringify({
            ok: false,
            terminal: "webhook_dead",
            error: "webhook_dead",
            http_status: err.httpStatus,
            discord_code: err.discordCode,
            event_type,
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      throw err;
    }

    return new Response(
      JSON.stringify({ ok: true, event_type, delivery_scope: deliveryScope, provider_message_id: providerMessageId }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    if (err instanceof DiscordReceiptMissingError) {
      return Response.json({ ok: false, terminal: "receipt_missing" }, { headers: corsHeaders });
    }
    return new Response(
      JSON.stringify({ error: String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
