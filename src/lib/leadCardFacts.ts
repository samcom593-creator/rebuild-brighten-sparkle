// What an agent sees about a lead (Sam, 2026-12-18): "Remove any type of that shows whether it's a C lead or B lead
// or A lead. Remove anything that shows how old the lead is. Nobody should see how old their leads are. Or what pool
// it is, excluding whether it's a veteran, beneficiary, or FEX. They should only have lead actual info."
//
// So the agent's card carries the client (name, state, age in years), what kind of client it is (veteran,
// beneficiary, final expense, mortgage), and what already happened on the phone. It never carries a letter grade,
// a pool or list name, a pack date, or how long the lead has existed. Lead Manager keeps grades and pools: that is
// the owner's distribution tool, not an agent screen.

/** Flags that describe the client or a past call. vantage / readymode_number / under_9mo name a source or an age. */
const CLIENT_FLAGS: Record<string, string> = {
  veteran: "Veteran",
  mortgage: "Mortgage",
  homeowner: "Homeowner",
  policyholder: "Has a policy",
  lapsed: "Lapsed policy",
  spouse: "Spouse opportunity",
  cc: "Card on file",
  direct_express: "Direct Express",
  bank_on_file: "Bank on file",
  no_bank: "No bank",
  ssn_collected: "SSN given before",
  bank_collected: "Bank given before",
  hung_up: "Gave info, then hung up",
};

export interface LeadFactChip { key: string; label: string; tone: "type" | "fact" | "warn" }

type LeadLike = {
  attrs?: Record<string, unknown> | null;
  quality_reason?: string | null;
  bundle_name?: string | null;
};

const text = (l: LeadLike) => `${l.quality_reason ?? ""} ${l.bundle_name ?? ""}`.toLowerCase();

/** The kind of client, in the words the scripts use. Only veteran, beneficiary and final expense name a list. */
export function leadTypeChips(l: LeadLike): LeadFactChip[] {
  const t = text(l);
  const out: LeadFactChip[] = [];
  if (l.attrs?.veteran === true || /\bveteran|\bvets?\b/.test(t)) out.push({ key: "type-veteran", label: "Veteran", tone: "type" });
  if (/beneficiar/.test(t)) out.push({ key: "type-beneficiary", label: "Beneficiary lead", tone: "type" });
  if (/\bfex\b|final expense/.test(t)) out.push({ key: "type-fex", label: "Final expense", tone: "type" });
  if (l.attrs?.mortgage === true || /\bmortgage\b/.test(t)) out.push({ key: "type-mortgage", label: "Mortgage", tone: "type" });
  return out;
}

/** Every chip for the card: client type first, then the facts on file. No grade, pool or age. */
export function leadFactChips(l: LeadLike): LeadFactChip[] {
  const out = leadTypeChips(l);
  const have = new Set(out.map((c) => c.label));
  for (const [key, label] of Object.entries(CLIENT_FLAGS)) {
    if (l.attrs?.[key] === true && !have.has(label)) out.push({ key, label, tone: key === "no_bank" ? "warn" : "fact" });
  }
  return out;
}

/**
 * The grade reason, rewritten as what happened before. quality_reason is the grader's sentence plus the list it came
 * from ("Talked to an agent, never bought · Veterans-D"): keep the call history, drop the grade and the list name.
 */
export function leadHistoryNote(reason: string | null | undefined): string | null {
  const r = (reason ?? "").trim();
  if (!r) return null;
  const head = r.split(" · ")[0].trim().toLowerCase();
  if (head.startsWith("warm")) return "Got to the bank or Social, or booked a call, then stopped. Pick up where it left off.";
  if (head.startsWith("talked to an agent")) return "Talked to an agent before and did not buy.";
  if (head.startsWith("bought on a dialer call")) return "Bought on a call before. Review their policy first.";
  if (head.startsWith("never reached")) return "Never answered before.";
  if (head.startsWith("callback they set")) return "Asked for a call back.";
  if (/ssn collected|bank collected|data collected/.test(head)) return "Gave their info on a past call and did not finish.";
  // "Royal Neighbors · Simplified Issue WL Ages 50-75 · Lapsed": a real policy, which is client information.
  const parts = r.split(" · ").map((p) => p.trim()).filter(Boolean);
  const status = parts[parts.length - 1]?.toLowerCase();
  if (parts.length >= 2 && ["lapsed", "declined", "cancelled", "canceled", "withdrawn", "not taken"].includes(status)) {
    const policy = parts.slice(0, -1).join(", ");
    return `${parts[parts.length - 1]} policy: ${policy}.`;
  }
  if (head === "supplier-reported policy owner") return "Reported to own a policy already.";
  return null;
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";

/**
 * A pack's name without its pool or date. "Jontay Taylor - Dec 16 (marketing)" -> "Jontay Taylor";
 * "AZ Final Expense | Dec 15 | Jontay Taylor" -> "AZ Final Expense | Jontay Taylor".
 */
export function cleanPackName(name: string | null | undefined): string {
  const raw = (name ?? "").trim();
  if (!raw) return "Your leads";
  const cleaned = raw
    .replace(/\((?:marketing|dialer|rewrite|winback|pos|aged|fresh|called leads)\)/gi, "")
    .replace(new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:,?\\s+\\d{4})?\\b`, "gi"), "")
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, "")
    .replace(/\s*[-|·•]\s*(?=[-|·•]|$)/g, " ")
    .replace(/^\s*[-|·•]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || "Your leads";
}

/** Client-file fields that name a list, a source or a date the lead was worked. Never shown to the agent. */
export const HIDDEN_DETAIL_KEYS: ReadonlySet<string> = new Set([
  "lead_type", "lead_pack", "lead_source", "source_file", "dialer_campaign",
  "call_date", "last_call_at", "times_dialed", "times_called",
]);

/** Source-history fields that name the list or when it was loaded. */
export const HIDDEN_SOURCE_KEYS: ReadonlySet<string> = new Set([
  "id", "observation_id", "source_name", "source_row", "observed_at",
]);
