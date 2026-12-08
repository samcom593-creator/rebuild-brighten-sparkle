// applicant-ask — the "ask a question" assistant on every applicant's /status page.
//
// Sam, 2026-12-08: applicants get emailed through the check-in list "with an ask
// questions bot so they can get to accept her on [get through it]".
//
// POST { action: "wins", applicationId }            → { wins, quote }   (verified numbers)
// POST { action: "ask",  applicationId, question }  → { answer, escalated }
//
// Guards:
//   * the application id must exist and not be do-not-contact / terminated (the /status
//     page is already public-by-id; this adds nothing a stranger could not already see),
//   * 15 questions per application per 24h, 3–500 chars,
//   * answers come ONLY from the FAQ rows, the applicant's own stage and the verified wins
//     below; no income promises; anything not covered is handed to recruiting staff in
//     Slack (#apex-recruiting-staff) and the applicant is told a person will follow up.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import { SCHEDULING_LINKS } from "../_shared/scheduling-links.ts";
import { buildSystemPrompt, keywordAnswer, parseModelReply, validQuestion, type Win } from "./logic.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL = "claude-haiku-5-5";
const DAILY_LIMIT = 15;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const body = await req.json().catch(() => ({})) as { action?: string; applicationId?: string; question?: string };
  const applicationId = typeof body.applicationId === "string" ? body.applicationId.trim() : "";
  if (!UUID.test(applicationId)) return json({ error: "Missing applicationId" }, 400);

  const { data: app, error: appErr } = await sb
    .from("applications")
    .select("id, first_name, state, license_status, license_progress, do_not_contact_at, terminated_at")
    .eq("id", applicationId)
    .maybeSingle();
  if (appErr) return json({ error: "lookup failed" }, 500);
  if (!app || app.do_not_contact_at || app.terminated_at) return json({ error: "not found" }, 404);

  const [{ data: winsRaw }, { data: quote }] = await Promise.all([
    sb.rpc("fn_new_agent_wins", { p_limit: 3 }),
    sb.rpc("fn_recruit_testimonial_of_day"),
  ]);
  const wins = (Array.isArray(winsRaw) ? winsRaw : []) as Win[];

  if ((body.action ?? "ask") === "wins") return json({ wins, quote: quote ?? null });

  const question = validQuestion(body.question);
  if (!question) return json({ error: "Ask a question between 3 and 500 characters." }, 400);

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await sb
    .from("applicant_questions")
    .select("id", { count: "exact", head: true })
    .eq("application_id", applicationId)
    .gte("created_at", since);
  if ((count ?? 0) >= DAILY_LIMIT) {
    return json({
      answer: "You've asked a lot today. A recruiter will reach out, or book a licensing call: " + SCHEDULING_LINKS.licensing,
      escalated: false,
      limited: true,
    });
  }

  const [{ data: faq }, { data: step }] = await Promise.all([
    sb.from("telegram_faq").select("question_pattern, answer_body, match_keywords, category").eq("active", true).limit(60),
    sb.from("next_step_progress").select("current_stage_key").eq("application_id", applicationId)
      .order("entered_at", { ascending: false }).limit(1),
  ]);
  const stageKey = (step?.[0]?.current_stage_key as string | undefined) ?? null;

  const system = buildSystemPrompt({
    firstName: app.first_name ?? "",
    state: app.state ?? "",
    licenseStatus: String(app.license_status ?? "unlicensed"),
    licenseProgress: String(app.license_progress ?? "unlicensed"),
    stageKey,
    faq: (faq ?? []).map((f) => ({ q: String(f.question_pattern ?? "").replace(/^\[SEED\]\s*/, ""), a: String(f.answer_body ?? "") })),
    wins,
  });

  let answer = "Good question. I'm getting a recruiter on it and they'll reach out to you shortly.";
  let needsHuman = true;
  let usedModel: string | null = null;
  const key = (Deno.env.get("ANTHROPIC_API_KEY") ?? "").trim();
  if (key) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, max_tokens: 400, system, messages: [{ role: "user", content: question }] }),
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) {
        const d = await r.json();
        const text = (d?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
        const parsed = parseModelReply(text);
        if (parsed) ({ answer, needsHuman, usedModel } = { answer: parsed.answer, needsHuman: parsed.needs_human, usedModel: MODEL });
      } else {
        console.error("anthropic", r.status, (await r.text()).slice(0, 300));
      }
    } catch (e) {
      console.error("anthropic call failed", String(e));
    }
  }

  // Model unavailable (no key, bad key, timeout): answer from the FAQ by keyword or the stage.
  if (!usedModel) {
    const kw = keywordAnswer(
      question,
      (faq ?? []).map((f) => ({
        q: String(f.question_pattern ?? ""),
        a: String(f.answer_body ?? ""),
        keywords: Array.isArray(f.match_keywords) ? f.match_keywords.map(String) : [],
        category: String(f.category ?? ""),
      })),
      String(app.license_progress ?? "unlicensed"),
    );
    if (kw) ({ answer, needsHuman, usedModel } = { answer: kw.answer, needsHuman: kw.needs_human, usedModel: "faq-keyword" });
  }

  let escalatedAt: string | null = null;
  if (needsHuman) {
    const token = (Deno.env.get("SLACK_BOT_TOKEN") ?? "").trim();
    const { data: dests } = await sb
      .from("messaging_destinations")
      .select("channel_id, is_enabled")
      .eq("channel_name", "apex-recruiting-staff")
      .eq("is_enabled", true)
      .limit(1);
    const dest = dests?.[0];
    if (token && dest?.is_enabled) {
      const text = `:question: *${app.first_name ?? "An applicant"}* (${app.state ?? "?"}, ${stageKey ?? app.license_progress ?? "unlicensed"}) asked the status-page assistant:\n> ${question.replace(/\n/g, " ")}\nFollow up: https://galaxyfinancial.org/status/${applicationId}`;
      const s = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ channel: dest.channel_id, text, unfurl_links: false }),
      }).then((x) => x.json()).catch((e) => { console.error("slack escalate", String(e)); return null; });
      if (s?.ok) escalatedAt = new Date().toISOString();
      else console.error("slack escalate failed", s?.error);
    }
  }

  await sb.from("applicant_questions").insert({
    application_id: applicationId,
    question,
    answer,
    needs_human: needsHuman,
    escalated_at: escalatedAt,
    stage_key: stageKey,
    model: usedModel,
  });

  return json({ answer, escalated: !!escalatedAt });
});
