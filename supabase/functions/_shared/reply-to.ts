// Where a recruit's reply lands (MP-ONBOARD-ANCHOR-PKG1, 2026-11-12; Galaxy inbox 2026-12-10).
//
// 2026-11-11: every galaxyfinancial.org / apex-financial.org mailbox returned 550,
// so replies went to info@kingofsales.net, the only inbox that existed.
// 2026-12-10: galaxyfinancial.org got real Neo mail. samuel@ is the inbox; a
// catch-all routes every other address (sam@, notifications@, alerts@, hello@,
// applications@ ...) into it, and samuel@ forwards a copy to info@kingofsales.net
// so the inbox bots (neo-core/neo-monitor) still see every reply. Verified end to
// end: a send to sam@galaxyfinancial.org reached info@kingofsales.net in ~5s.
// So the Reply-To is now sam@galaxyfinancial.org, the same address the mail is From.
// apex-financial.org still has no mailboxes (its MX points at a canceled Google
// Workspace), so it stays refused.
//
// resolveReplyTo() is the one rule: a caller (or the EMAIL_REPLY_TO secret) may
// name another inbox, but never an empty value and never an address on a domain
// that receives no mail. Pure, no remote imports, so reply-to.test.ts runs offline.

export const RECRUIT_REPLY_TO = "sam@galaxyfinancial.org";

/** Sam's working inbox, read by the inbox bots; owner alerts still go straight here. */
export const OWNER_INBOX = "info@kingofsales.net";

/** Domains that send mail but receive none (every mailbox probed returned 550). */
export const NO_MAILBOX_DOMAINS: readonly string[] = ["apex-financial.org"];

/** "Name <a@b.com>" or "a@b.com" -> "a@b.com" (lower-cased); "" when there is no address. */
export function replyAddress(value: unknown): string {
  const s = String(value ?? "").trim();
  if (!s) return "";
  const m = s.match(/<([^<>]+)>\s*$/);
  const addr = (m ? m[1] : s).trim().toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr) ? addr : "";
}

/** The candidate when it is a real, receiving inbox; otherwise RECRUIT_REPLY_TO. */
export function resolveReplyTo(candidate?: string | null): string {
  const addr = replyAddress(candidate);
  if (!addr) return RECRUIT_REPLY_TO;
  const domain = addr.slice(addr.lastIndexOf("@") + 1);
  if (NO_MAILBOX_DOMAINS.includes(domain)) return RECRUIT_REPLY_TO;
  return String(candidate).trim();
}
