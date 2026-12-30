// The carrier, its colour and the policy's status for a My Leads card (Sam, 2026-12-29). Client information only.
export type CardRow = { attrs: Record<string, unknown> | null };
export type NamedRow = CardRow & { first_name: string | null; last_name: string | null };

// The labels a pack uses when it knows a policy exists but not whose: they are not carriers.
const NOT_A_CARRIER = new Set(["readymode reported sale", "pos pack", "policy info on file", "readymode pos campaign"]);

/** The carrier of the policy the client already owns, or null. */
export function leadCarrier(l: CardRow): string | null {
  for (const key of ["policy_carrier", "pos_source"]) {
    const v = l.attrs?.[key];
    if (typeof v === "string" && v.trim() && !NOT_A_CARRIER.has(v.trim().toLowerCase())) return v.trim();
  }
  return null;
}

export type Tone = { badge: string; stripe: string; avatar: string; pill: string };
const TONES: Record<string, Tone> = {
  americo: { badge: "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300", stripe: "!border-l-sky-500", avatar: "bg-sky-500/20 text-sky-700 dark:text-sky-200", pill: "data-[on=true]:bg-sky-500 data-[on=true]:border-sky-500" },
  "lincoln heritage": { badge: "border-violet-500/40 bg-violet-500/15 text-violet-700 dark:text-violet-300", stripe: "!border-l-violet-500", avatar: "bg-violet-500/20 text-violet-700 dark:text-violet-200", pill: "data-[on=true]:bg-violet-500 data-[on=true]:border-violet-500" },
  "senior life": { badge: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", stripe: "!border-l-emerald-500", avatar: "bg-emerald-500/20 text-emerald-700 dark:text-emerald-200", pill: "data-[on=true]:bg-emerald-500 data-[on=true]:border-emerald-500" },
  "american amicable": { badge: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300", stripe: "!border-l-amber-500", avatar: "bg-amber-500/20 text-amber-700 dark:text-amber-200", pill: "data-[on=true]:bg-amber-500 data-[on=true]:border-amber-500" },
  "mutual of omaha": { badge: "border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300", stripe: "!border-l-blue-500", avatar: "bg-blue-500/20 text-blue-700 dark:text-blue-200", pill: "data-[on=true]:bg-blue-500 data-[on=true]:border-blue-500" },
  ethos: { badge: "border-teal-500/40 bg-teal-500/15 text-teal-700 dark:text-teal-300", stripe: "!border-l-teal-500", avatar: "bg-teal-500/20 text-teal-700 dark:text-teal-200", pill: "data-[on=true]:bg-teal-500 data-[on=true]:border-teal-500" },
  "combined (chubb)": { badge: "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300", stripe: "!border-l-rose-500", avatar: "bg-rose-500/20 text-rose-700 dark:text-rose-200", pill: "data-[on=true]:bg-rose-500 data-[on=true]:border-rose-500" },
};
const SPARE: Tone[] = [
  { badge: "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300", stripe: "!border-l-fuchsia-500", avatar: "bg-fuchsia-500/20 text-fuchsia-700 dark:text-fuchsia-200", pill: "data-[on=true]:bg-fuchsia-500 data-[on=true]:border-fuchsia-500" },
  { badge: "border-cyan-500/40 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300", stripe: "!border-l-cyan-500", avatar: "bg-cyan-500/20 text-cyan-700 dark:text-cyan-200", pill: "data-[on=true]:bg-cyan-500 data-[on=true]:border-cyan-500" },
  { badge: "border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300", stripe: "!border-l-orange-500", avatar: "bg-orange-500/20 text-orange-700 dark:text-orange-200", pill: "data-[on=true]:bg-orange-500 data-[on=true]:border-orange-500" },
];
const PLAIN: Tone = { badge: "border-border bg-muted/40 text-foreground", stripe: "!border-l-transparent", avatar: "bg-primary/15 text-primary", pill: "data-[on=true]:bg-primary data-[on=true]:border-primary" };

export function carrierTone(carrier: string | null): Tone {
  if (!carrier) return PLAIN;
  const key = carrier.toLowerCase();
  if (TONES[key]) return TONES[key];
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SPARE[h % SPARE.length];
}

/** The policy's status in plain words, or null when the sheet had none. */
export function policyStanding(raw: unknown): { label: string; good: boolean | null } | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (!s || ["no status", "unknown", "policy number", "n/a", "none"].includes(s)) return null;
  if (s.includes("extended")) return { label: "In force, extended term", good: true };
  if (/^(inforce|in force|active|active \(inforce\)|paid up|paid-up)$/.test(s)) return { label: s.startsWith("paid") ? "Paid up" : "In force", good: true };
  if (/lapse|cancel|non-active|terminat|surrender/.test(s)) return { label: raw.trim().replace(/^\w/, (c) => c.toUpperCase()), good: false };
  return { label: raw.trim().replace(/^\w/, (c) => c.toUpperCase()), good: null };
}

/** A policy worth calling about first: $100 a month or more. */
export const BIG_POLICY_MONTHLY = 100;
export function monthlyPremium(l: CardRow): number | null {
  const m = l.attrs?.policy_monthly_premium;
  if (typeof m === "number" && m > 0) return m;
  const a = l.attrs?.policy_annual_premium;
  return typeof a === "number" && a > 0 ? a / 12 : null;
}
