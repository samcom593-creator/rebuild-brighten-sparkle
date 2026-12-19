/**
 * Galaxy Dialer seat dues (Sam, 2026-12-09): $185 a week on Cash App, agent taps "I paid", owner verifies.
 * Free for an agent's first 30 days, or with IP above $20K and activation above 60% in the last 30 days.
 * The seat switches off by itself after 3 dialing days in a row with no sale in the first week, after 7 dialing days
 * with no sale, or when the week is not verified by its due time. Rules live in migration 20261210020000;
 * 20261211170000 adds "no_sale_yesterday".
 *
 * Positive framing (Sam, 2026-12-18): the agent's card never counts days since a sale and never gives a no-sale
 * reason. A paused seat says it is paused and how to get it back (pausedText). The owner keeps the reason (stopText).
 */
export type DuesPaid = "free" | "waived" | "verified" | "claimed" | "rejected" | "none";
export type DuesStop = "unpaid" | "first_week_no_sale" | "seven_days_no_sale" | "no_sale_yesterday";

export interface MyDialerDues {
  seat: boolean;
  on?: boolean;
  off_reason?: string | null;
  free_reason?: "new" | "producer" | null;
  free_until?: string | null;
  week_start?: string;
  due_at?: string;
  paid?: DuesPaid;
  streak?: number;
  day_n?: number;
  amount_cents?: number;
  cashapp_tag?: string | null;
}

export interface OwnerDuesSeat {
  user_id: string;
  name: string;
  on: boolean;
  off_reason: string | null;
  day_n: number;
  free_reason: "new" | "producer" | null;
  free_until: string | null;
  ip_30d: number;
  activation: number;
  last_sale_on: string | null;
  streak: number;
  week_start: string;
  due_at: string;
  paid: DuesPaid;
  block: DuesStop | null;
}

export interface OwnerDuesPayment {
  id: string;
  user_id: string;
  name: string;
  week_start: string;
  amount_cents: number;
  cashapp_name: string | null;
  claimed_at: string;
}

export interface OwnerDues {
  amount_cents: number;
  cashapp_tag: string | null;
  seats: OwnerDuesSeat[];
  waiting: OwnerDuesPayment[];
}

export const dollars = (cents: number | undefined) => `$${Math.round((cents ?? 18500) / 100).toLocaleString("en-US")}`;

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Phoenix" });
const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Mon, Dec 14": the last day to pay (the due time is midnight after it, Phoenix). */
export function lastPayDay(dueAt: string | undefined): string {
  if (!dueAt) return "";
  return DAY.format(new Date(new Date(dueAt).getTime() - 60_000));
}

/** A plain date from the database ("2026-12-22") as "Dec 22". */
export function plainDate(day: string | null | undefined): string {
  return day ? DATE.format(new Date(`${day}T00:00:00Z`)) : "";
}

/** Owner wording: why the seat switched off. Never shown to the agent whose seat it is. */
export function stopText(reason: string | null | undefined): string {
  switch (reason) {
    case "unpaid": return "This week's dues were not verified in time.";
    case "first_week_no_sale": return "3 dialing days in a row with no sale in your first week.";
    case "seven_days_no_sale": return "7 dialing days with no sale.";
    case "no_sale_yesterday": return "Dialed yesterday with no sale.";
    default: return "Sam switched your seat off.";
  }
}

/** Agent wording for a paused seat: what it is and the one way back, with no reason that counts sales. */
export function pausedText(reason: string | null | undefined): { head: string; ask: boolean } {
  return reason === "unpaid"
    ? { head: "Your seat is paused until this week's dues are verified.", ask: false }
    : { head: "Your seat is paused.", ask: true };
}

/** Cash App link with the amount filled in, or null while no $cashtag is set. */
export function cashAppLink(tag: string | null | undefined, cents: number | undefined): string | null {
  const clean = (tag ?? "").trim().replace(/^\$/, "");
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(clean)) return null;
  return `https://cash.app/$${clean}/${Math.round((cents ?? 18500) / 100)}`;
}

/** One line on where this agent stands this week. */
export function duesLine(d: MyDialerDues): string {
  const amount = dollars(d.amount_cents);
  if (d.free_reason === "new") return `Free until ${plainDate(d.free_until)} (your first 30 days). Then ${amount} a week.`;
  if (d.free_reason === "producer") return "Free this week: your IP is above $20K with activation above 60% in the last 30 days.";
  switch (d.paid) {
    case "verified": return `Paid for this week. Next ${amount} is due by the end of Monday.`;
    case "waived": return "This week is covered.";
    case "claimed": return "Payment sent. Waiting for Sam to verify it.";
    case "rejected": return `Sam could not find your payment. Send ${amount} again and press I paid.`;
    default: return `${amount} due by the end of ${lastPayDay(d.due_at)}.`;
  }
}

export const needsPayment = (d: MyDialerDues) => !d.free_reason && (d.paid === "none" || d.paid === "rejected");

/** Owner's one-line read of a seat's dues. */
export function ownerDuesText(s: OwnerDuesSeat): { text: string; tone: "live" | "off" | "flag" } {
  if (!s.on && s.off_reason) return { text: `Off: ${stopText(s.off_reason).replace("your", "their")}`, tone: "flag" };
  if (s.free_reason === "new") return { text: `Free to ${plainDate(s.free_until)} · ${s.streak} dialing ${s.streak === 1 ? "day" : "days"} since a sale`, tone: "live" };
  if (s.free_reason === "producer") return { text: `Free: IP $${Math.round(s.ip_30d).toLocaleString("en-US")}, ${Math.round(s.activation * 100)}% active`, tone: "live" };
  const paid = { verified: "Paid this week", waived: "Week waived", claimed: "Says paid: verify", rejected: "Payment not found", none: `Due ${lastPayDay(s.due_at)}`, free: "Free" }[s.paid];
  return { text: `${paid} · ${s.streak} dialing ${s.streak === 1 ? "day" : "days"} since a sale`, tone: s.paid === "verified" || s.paid === "waived" ? "live" : "flag" };
}
export const OWNER_DUES_KEY = ["galaxy-dialer", "owner-dues"];
