// instagram-dm-nudge — MP-305 Wave 3: the follow-up engine Sam's inbox never had.
//
// Every 10 minutes (pg_cron apex-instagram-dm-nudge) this asks the database for
// threads where the ball is in the prospect's court and nudges them, in Sam's
// voice, inside Meta's 24h messaging window:
//   nudge1  bot asked a question, 60+ min of silence, window still open
//   nudge2  business thread, 20+ h since their last message (window closing)
// Then it chases abandoned applications that left an email, whatever platform
// they came from: one recovery email, stamped only on a Resend id.
//
// Everything it sends goes through send-instagram-dm, which attaches the Meta
// receipt (mid) or the refusal to the row, so v_ig_followup_truth grades on
// deliveries, never on rows written. Candidates come from fn_ig_nudge_candidates()
// (single source of truth; the SQL excludes any thread Sam typed in).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { sendEmail } from "../_shared/email.ts";
import { instagramPaused } from "../_shared/instagram-pause.ts";
import { recoveryEmailText, recoveryLink } from "../_shared/recovery-email.ts";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const MAX_SENDS_PER_RUN = 20;

const NUDGE1_BUSINESS = [
  "still there? one question and i'll get you going",
  "you went quiet on me 😂 you in or nah?",
  "lmk, i got you either way 🙏",
];
const NUDGE1_OPENER = ["no pressure, just lmk what you're here for 🙏"];
const NUDGE2 = ["window's closing on my end. you want in or nah? no pressure"];
const pick = (arr: string[], seed: string) => { let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0; return arr[h % arr.length]; };

Deno.serve(async (req) => {
  const expected = Deno.env.get("APEX_BOT_TOKEN") ?? "";
  if (!expected || (req.headers.get("authorization") ?? "") !== `Bearer ${expected}`) return json({ ok: false, error: "unauthorized" }, 401);
  const base = Deno.env.get("SUPABASE_URL") ?? "https://xrzweoneiieddzxogewk.supabase.co";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const sb = createClient(base, serviceKey, { auth: { persistSession: false } });
  const dryRun = new URL(req.url).searchParams.get("dry_run") === "1";

  const receipts: Array<Record<string, unknown>> = [];
  let sent = 0, failed = 0, emailed = 0;

  // ── DM nudges ──
  // Sam's pause (2026-11-04): while paused the candidates are not even read, so no DM leaves and
  // nothing is marked attempted. The recovery emails further down are not Instagram and still run.
  const pause = await instagramPaused(sb);
  let cands: unknown[] | null = null;
  if (!pause.paused) {
    const { data, error: cErr } = await sb.rpc("fn_ig_nudge_candidates");
    if (cErr) return json({ ok: false, error: `candidates: ${cErr.message}` }, 500);
    cands = data;
  }
  for (const c of (cands ?? []) as Array<{ external_id: string; sender_handle: string | null; stage: number; business: boolean; last_out_body: string | null }>) {
    if (sent + failed >= MAX_SENDS_PER_RUN) break;
    const text = c.stage === 2 ? pick(NUDGE2, c.external_id) : pick(c.business ? NUDGE1_BUSINESS : NUDGE1_OPENER, c.external_id);
    const tag = `nudge${c.stage}`;
    if (dryRun) { receipts.push({ external_id: c.external_id, handle: c.sender_handle, tag, text, dry_run: true }); continue; }
    try {
      const r = await fetch(`${base}/functions/v1/send-instagram-dm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ recipient_id: c.external_id, external_id: c.external_id, message: text, tag }),
      });
      const j = await r.json().catch(() => ({}));
      if (j?.ok) sent++; else failed++;
      receipts.push({ external_id: c.external_id, handle: c.sender_handle, tag, ok: !!j?.ok, id: j?.id ?? null, error: j?.error ?? null, kind: j?.kind ?? null });
    } catch (e) { failed++; receipts.push({ external_id: c.external_id, tag, ok: false, error: String(e).slice(0, 160) }); }
  }

  // ── Abandoned applications that left an email ──
  // partial_applications.step = 'inbound_dm' rows are the brain's own thread stubs
  // (no form was ever started); only real form steps with an address count.
  const key = Deno.env.get("RESEND_API_KEY") ?? "";
  const { data: parts, error: pErr } = await sb.rpc("fn_ig_abandoned_partials");
  if (pErr) receipts.push({ partials_error: pErr.message });
  const partials = (parts ?? []) as Array<{ id: string; email: string; first_name: string | null; step: string | null }>;
  // The saved answers carry the source and recruiter the link has to keep. If they cannot be
  // read, nobody is emailed this run; the next one is 10 minutes away.
  const saved = new Map<string, Record<string, unknown> | null>();
  if (partials.length) {
    const { data: rows, error: fErr } = await sb.from("partial_applications").select("id, form_data").in("id", partials.map((p) => p.id));
    if (fErr) receipts.push({ partials_error: fErr.message });
    for (const r of (rows ?? []) as Array<{ id: string; form_data: Record<string, unknown> | null }>) saved.set(r.id, r.form_data);
  }
  for (const p of partials) {
    if (!key) break;
    if (!saved.has(p.id)) continue;
    const form = saved.get(p.id);
    const link = recoveryLink(p.id, form);
    if (dryRun) { receipts.push({ partial_id: p.id, email: p.email, link, dry_run: true }); continue; }
    try {
      // sendEmail drops suppressed and non-routable recipients before Resend sees them;
      // a refusal stays unstamped, so it reads as not sent, never as recovered.
      const res = await sendEmail({
        from: "Sam James <alerts@galaxyfinancial.org>", reply_to: "info@kingofsales.net", to: p.email,
        subject: "you started the application, sam",
        text: recoveryEmailText(p.first_name, form, link),
        tagName: "instagram-dm-nudge",
      });
      if (res.ok && res.id) {
        await sb.from("partial_applications").update({ recovery_email_sent_at: new Date().toISOString() }).eq("id", p.id);
        emailed++; receipts.push({ partial_id: p.id, email: p.email, resend_id: res.id });
      } else receipts.push({ partial_id: p.id, email: p.email, error: (res.error ?? "not sent").slice(0, 160), refused: res.refused ?? null });
    } catch (e) { receipts.push({ partial_id: p.id, error: String(e).slice(0, 160) }); }
  }

  return json({ ok: true, dry_run: dryRun, paused: pause.paused, candidates: (cands ?? []).length, sent, failed, partials: (parts ?? []).length, emailed, receipts: receipts.slice(0, 40) });
});
