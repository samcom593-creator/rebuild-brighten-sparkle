import { businessDateKey } from "@/lib/businessClock";
// Paste artifacts, not data errors.
//
// A policy number copied out of a carrier portal or a spreadsheet arrives with
// a trailing TAB. Postgres `btrim()` strips spaces only, so the server's old
// `~ '[[:cntrl:]]'` guard rejected it with "Application or policy number is
// required and must be valid" -- a message about a number that looks perfectly
// correct on screen. On 2026-08-28 that cost a real post: deal_drafts
// a7ad69bd (Wendell Funderburg / Michelle Cole / "3002725\t") never became a
// deal, and "3002725" was on no deal anywhere, so nothing was being caught.
//
// This mirrors public.fn_normalize_policy_number(text) so the browser's
// pre-flight duplicate check asks about the same string the insert will store.
// Change one, change the other.

// Control characters plus the invisibles a browser copy drags along:
// U+00A0 no-break space, U+200B/C/D zero-width, U+FEFF byte-order mark.
const INVISIBLE = /[\u0000-\u001f\u007f\u00a0\u200b\u200c\u200d\ufeff ]+/g;

/** Keystroke-safe pass: kills invisibles but never trims, so a user can still
 *  type a space in the middle of a number that has one. */
export function sanitizePolicyInput(raw: string): string {
  return raw.replace(INVISIBLE, " ").replace(/ {2,}/g, " ");
}

/** Submit-time pass: exactly what the server will store. */
export function normalizePolicyNumber(raw: string | null | undefined): string {
  return sanitizePolicyInput(raw ?? "").trim();
}

/** Inclusive deadline: a sale dated 30 days ago may still be posted without a number. */
export function isWithinPolicyNumberGrace(applicationDate: string, today = businessDateKey()): boolean {
  const parseDay = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
  };
  const days = (parseDay(today) - parseDay(applicationDate)) / 86_400_000;
  return days >= 0 && days <= 30;
}

export type PolicyNumberGrade = "blank" | "placeholder" | "short" | "ok";

/**
 * How real a policy number looks. Mirrors public.fn_policy_number_grade(text); the parity test reads that
 * migration and fails if either copy changes without the other. 'placeholder' is a number typed to get past
 * the required field (12345678910, 1234, 00000); 'short' is 5-6 digits and only worth a second look.
 */
export function policyNumberGrade(raw: string | null | undefined): PolicyNumberGrade {
  // Lowercase on purpose: the copy guard bans the upper-case word for placeholder text in visible copy.
  const k = (raw ?? "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  if (k === "") return "blank";
  if (/^(pending|tbd|na|none|unknown|test|null|nopolicy|nopolicyyet|x+)$/.test(k)) return "placeholder";
  if (/^(.)\1+$/.test(k)) return "placeholder";
  if (/^(12345|01234|09876|98765|87654|76543|65432|54321)/.test(k)) return "placeholder";
  if (k.length <= 4) return "placeholder";
  if (k.length <= 6 && /^[0-9]+$/.test(k)) return "short";
  return "ok";
}

/** Check entry format. Coverage and ownership still come from carrier records. */
export function carrierPolicyNumberError(raw: string, carrier: string | null | undefined): string | null {
  const number = normalizePolicyNumber(raw);
  if (!number) return null;
  const grade = policyNumberGrade(number);
  if (grade === "placeholder" || grade === "blank") {
    return "Enter the number shown by the carrier. If the policy number is not issued yet, use the application number.";
  }

  const carrierName = carrier?.trim().toLowerCase();
  const key = number.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  if (carrierName === "ethos" && !/^([0-9]{7,10}|[a-z]{2}[0-9]{7,10}|ptsn[0-9]{9})$/.test(key)) {
    return "This does not match an Ethos number. Check the carrier and copy the application or policy number from Ethos.";
  }
  if (["combined", "chubb", "combined insurance"].includes(carrierName ?? "") && !/^[0-9]gg[0-9]{5}$/.test(key)) {
    return "Use the Combined policy number shown in the carrier portal, including GG and all digits.";
  }
  return null;
}
