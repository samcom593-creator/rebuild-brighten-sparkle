import { base64Utf8 } from "../_shared/base64-utf8.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

Deno.serve(async req => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!key || req.headers.get("authorization") !== "Bearer " + key) return new Response("Forbidden", { status: 403 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, key);
  const { data: rows, error } = await db.rpc("claim_owner_sms");
  if (error) return new Response("Unable to claim notifications", { status: 503 });
  if (!rows?.length) return Response.json({ claimed: 0 });
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID"), secret = Deno.env.get("TWILIO_AUTH_TOKEN");
  const from = Deno.env.get("TWILIO_MESSAGING_SID") || Deno.env.get("TWILIO_FROM");
  let receipt: string | null = null, failure = "SMS sender is not configured";
  const digits = String(rows[0].phone ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const pos = rows.filter((row: { kind: string }) => row.kind === "pos").length;
  const textbelt = Deno.env.get("TEXTBELT_KEY");
  if (textbelt && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
    try {
      const response = await fetch("https://textbelt.com/text", { method: "POST", signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({ key: textbelt, sender: "Galaxy Financial", phone: "+1" + digits, message: `Galaxy Financial: ${pos} non-Ethos deals and ${rows.length-pos} recruiting handoffs need review. Open your Galaxy dashboard. Reply STOP to opt out.` }) });
      const body = await response.json();
      if (response.ok && body.success === true && body.textId) receipt = "textbelt:" + String(body.textId);
      else failure = "Textbelt refused SMS: " + String(body.error ?? response.status).slice(0,120);
    } catch { failure = "Textbelt unavailable"; }
  } else if (sid && secret && from && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
    const params = new URLSearchParams({ To: "+1" + digits,
      Body: `Galaxy priority review: ${pos} non-Ethos deals, ${rows.length-pos} recruiting handoffs. https://galaxyfinancial.org/dashboard/priority`,
      [from.startsWith("MG") ? "MessagingServiceSid" : "From"]: from });
    try {
      const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: "POST", headers: { Authorization: "Basic " + base64Utf8(sid + ":" + secret) }, body: params, signal: AbortSignal.timeout(15000),
      });
      const body = await response.json();
      if (response.ok && /^SM[0-9a-f]{32}$/i.test(body.sid)) receipt = body.sid;
      else failure = "Provider refused SMS (" + response.status + ")";
    } catch { failure = "SMS provider unavailable"; }
  }
  for (const row of rows) {
    const { error: saveError } = await db.from("owner_sms_outbox").update({ provider_id: receipt, last_error: receipt ? null : failure,
      available_at: new Date(Date.now() + (textbelt || (sid && from && secret) ? 10 : 60) * 60000).toISOString() }).eq("item_id", row.item_id).eq("attempt", row.attempt);
    if (saveError) return new Response("Unable to save delivery receipt", { status: 503 });
  }
  return Response.json({ claimed: rows.length, accepted: !!receipt, reason: receipt ? undefined : failure });
});
