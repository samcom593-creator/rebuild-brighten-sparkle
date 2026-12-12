/**
 * Carrier coverage tracker (Sam, 2026-12-08): which posted deals the carriers actually list.
 *
 * Source: owner_carrier_coverage() (definer, admin only). Every site deal of the window is one of:
 *   on file under the seller's own writing code, on file under another agent's code,
 *   missing from every code we can read (with a reason), or sold with a carrier we have no feed for.
 * The wording here is what the owner Home card prints; keep it plain.
 */

export const COVERAGE_REASONS = [
  "same_sale_other_post", "number_mistyped", "match_other_code", "no_policy_number",
  "too_new", "no_writing_code", "not_listed",
] as const;
export type CoverageReason = (typeof COVERAGE_REASONS)[number];

export const REASON_LABEL: Record<CoverageReason, string> = {
  same_sale_other_post: "Same sale posted twice",
  number_mistyped: "Policy number mistyped",
  match_other_code: "Filed under another code",
  no_policy_number: "No policy number",
  too_new: "Posted in the last 2 days",
  no_writing_code: "No writing code",
  not_listed: "Not in the carrier's list",
};

export interface CoverageSource { carrier: string; lastOkAt: string | null; hoursStale: number | null }
export interface CoverageTotals {
  posted: number; onFile: number; otherCode: number; missing: number; missingAp: number;
  noFeed: number; agentsMissing: number; agentsEmptyTab: number;
}
export interface CoverageAgent {
  agentId: string; name: string; posted: number; onFile: number; otherCode: number;
  otherCodeNames: string | null; missing: number; missingAp: number; noFeed: number;
  topReason: CoverageReason | null; lastPostedOn: string | null; tabEmpty: boolean;
}
export interface CoverageDeal {
  dealId: string; agentId: string; agent: string; client: string | null; carrier: string | null;
  policyNumber: string | null; postedOn: string; annualPremium: number | null; reason: CoverageReason;
  writtenUnder: string | null; otherPoster: string | null; carrierNumber: string | null;
}
export interface CountedTwiceRow {
  agent: string; policyNumber: string | null; source: string; extraAp: number | null; siteAp: number | null; postedOn: string | null;
}
/** Deals joined to a carrier record on client details, and what happened to the number typed on the post. */
export interface CoverageMerged { linked: number; numbers: number; blocked: number }
export interface CoverageTrendPoint { day: string; missing: number; missingAp: number; otherCode: number; countedTwice: number }
export interface CoveragePayload {
  asOf: string; windowDays: number; sources: CoverageSource[]; merged: CoverageMerged | null;
  totals: CoverageTotals; agents: CoverageAgent[]; deals: CoverageDeal[];
  countedTwice: { count: number; annualPremium: number; rows: CountedTwiceRow[] };
  trend: CoverageTrendPoint[];
}

const BAD = "The carrier coverage list returned an unexpected result.";
function obj(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(BAD);
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(BAD);
  return value;
}
function str(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new Error(BAD);
  return value.trim() || null;
}
function need(value: unknown): string {
  const parsed = str(value);
  if (parsed === null) throw new Error(BAD);
  return parsed;
}
function num(value: unknown): number | null {
  if (value == null) return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) throw new Error(BAD);
  return parsed;
}
function count(value: unknown): number {
  const parsed = num(value);
  if (parsed === null || parsed < 0 || !Number.isInteger(parsed)) throw new Error(BAD);
  return parsed;
}
function money(value: unknown): number {
  const parsed = num(value);
  if (parsed === null || parsed < 0) throw new Error(BAD);
  return parsed;
}
function reason(value: unknown): CoverageReason {
  // Ayro was retired on 2026-12-08. A payload from before that release still carries its reason.
  if (value === "other_book") return "no_writing_code";
  if (typeof value !== "string" || !(COVERAGE_REASONS as readonly string[]).includes(value)) throw new Error(BAD);
  return value as CoverageReason;
}

/** Validate the RPC contract: a count that fails to parse is an error, never a zero. */
export function parseCarrierCoverage(raw: unknown): CoveragePayload {
  const root = obj(raw);
  const totals = obj(root.totals);
  const twice = obj(root.counted_twice);
  return {
    asOf: need(root.as_of),
    windowDays: count(root.window_days),
    sources: list(root.sources).map((item) => {
      const row = obj(item);
      return { carrier: need(row.carrier), lastOkAt: str(row.last_ok_at), hoursStale: num(row.hours_stale) };
    }),
    merged: root.merged == null ? null : (() => {
      const row = obj(root.merged);
      return { linked: count(row.linked), numbers: count(row.numbers), blocked: count(row.blocked) };
    })(),
    totals: {
      posted: count(totals.posted), onFile: count(totals.on_file), otherCode: count(totals.other_code),
      missing: count(totals.missing), missingAp: money(totals.missing_ap), noFeed: count(totals.no_feed),
      agentsMissing: count(totals.agents_missing), agentsEmptyTab: count(totals.agents_empty_tab),
    },
    agents: list(root.agents).map((item) => {
      const row = obj(item);
      return {
        agentId: need(row.agent_id), name: str(row.name) ?? "—", posted: count(row.posted), onFile: count(row.on_file),
        otherCode: count(row.other_code), otherCodeNames: str(row.other_code_names), missing: count(row.missing),
        missingAp: money(row.missing_ap), noFeed: count(row.no_feed),
        topReason: row.top_reason == null ? null : reason(row.top_reason),
        lastPostedOn: str(row.last_posted_on), tabEmpty: row.tab_empty === true,
      };
    }),
    deals: list(root.deals).map((item) => {
      const row = obj(item);
      return {
        dealId: need(row.deal_id), agentId: need(row.agent_id), agent: str(row.agent) ?? "—", client: str(row.client),
        carrier: str(row.carrier), policyNumber: str(row.policy_number), postedOn: need(row.posted_on),
        annualPremium: num(row.annual_premium), reason: reason(row.reason), writtenUnder: str(row.written_under),
        otherPoster: str(row.other_poster), carrierNumber: str(row.carrier_number),
      };
    }),
    countedTwice: {
      count: count(twice.count), annualPremium: money(twice.annual_premium),
      rows: list(twice.rows).map((item) => {
        const row = obj(item);
        return {
          agent: str(row.agent) ?? "—", policyNumber: str(row.policy_number), source: str(row.source) ?? "outside book",
          extraAp: num(row.extra_ap), siteAp: num(row.site_ap), postedOn: str(row.posted_on),
        };
      }),
    },
    trend: list(root.trend).map((item) => {
      const row = obj(item);
      return {
        day: need(row.day), missing: count(row.missing), missingAp: money(row.missing_ap),
        otherCode: count(row.other_code), countedTwice: count(row.counted_twice),
      };
    }),
  };
}

/** Why one deal is not in the carrier's records, in a sentence the owner can act on. */
export function dealReasonLine(deal: CoverageDeal): string {
  const carrierHas = deal.carrierNumber ? ` Carrier has ${deal.carrierNumber}.` : "";
  switch (deal.reason) {
    case "same_sale_other_post":
      return `Same sale as ${deal.otherPoster ?? "another agent"}'s post.${carrierHas}`;
    case "number_mistyped":
      return `Policy number looks mistyped.${carrierHas}`;
    case "match_other_code":
      return `Carrier has this sale under ${deal.writtenUnder ?? "another agent"}'s code${deal.carrierNumber ? ` as ${deal.carrierNumber}` : ""}.`;
    case "no_policy_number":
      return "No usable policy number on the post.";
    case "too_new":
      return "Posted in the last 2 days. Carriers usually list it by the next read.";
    case "no_writing_code":
      return "No writing code in the Ethos or Combined downline.";
    case "not_listed":
      return "Not in the carrier's list under any writing code.";
  }
}

/** "21 not found · $30,033 a year · 36 filed under Michael Kayembe, Samuel James". */
export function agentLine(agent: CoverageAgent, money: (n: number) => string): string {
  const parts: string[] = [];
  if (agent.missing > 0) parts.push(`${agent.missing} not found`, `${money(agent.missingAp)} a year`);
  if (agent.otherCode > 0) parts.push(`${agent.otherCode} filed under ${agent.otherCodeNames ?? "another agent's code"}`);
  if (agent.onFile > 0) parts.push(`${agent.onFile} on file`);
  return parts.join(" · ");
}

/** "Ethos read 12 minutes ago" / "Combined last read 15 days ago". Hours never go negative. */
export function sourceLine(source: CoverageSource): { text: string; stale: boolean } {
  if (source.hoursStale === null || source.lastOkAt === null) return { text: `${source.carrier} has never been read`, stale: true };
  const hours = Math.max(0, source.hoursStale);
  const stale = hours >= 24;
  if (hours < 1) {
    const minutes = Math.max(1, Math.round(hours * 60));
    return { text: `${source.carrier} read ${minutes} minute${minutes === 1 ? "" : "s"} ago`, stale };
  }
  if (hours < 48) {
    const whole = Math.round(hours);
    return { text: `${source.carrier} ${stale ? "last read" : "read"} ${whole} hour${whole === 1 ? "" : "s"} ago`, stale };
  }
  return { text: `${source.carrier} last read ${Math.round(hours / 24)} days ago`, stale };
}

/** Change in the not-found count against the previous daily snapshot, or null on day one. */
export function trendLine(trend: readonly CoverageTrendPoint[]): string | null {
  if (trend.length < 2) return null;
  const last = trend[trend.length - 1];
  const previous = trend[trend.length - 2];
  const change = last.missing - previous.missing;
  if (change === 0) return `No change since ${previous.day} (${last.missing}).`;
  return `${change > 0 ? "Up" : "Down"} ${Math.abs(change)} since ${previous.day} (${previous.missing} to ${last.missing}).`;
}

export function dealsForAgent(deals: readonly CoverageDeal[], agentId: string): CoverageDeal[] {
  return deals.filter((deal) => deal.agentId === agentId);
}

/** "Dec 8" for a date key or a timestamp. A date key is a calendar day, never shifted by the viewer's zone. */
export function dayLabel(value: string | null): string {
  if (!value) return "never";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(dateOnly ? { timeZone: "UTC" } : {}) });
}

/** "14 deals matched to the carrier on client details. 9 policy numbers corrected; 5 left as typed." */
export function mergedLine(merged: CoverageMerged | null): string | null {
  const total = merged ? merged.linked + merged.numbers : 0;
  if (!merged || total === 0) return null;
  const lead = `${total} ${total === 1 ? "deal" : "deals"} matched to the carrier on client details.`;
  const parts: string[] = [];
  if (merged.numbers > 0) parts.push(`${merged.numbers} policy ${merged.numbers === 1 ? "number" : "numbers"} corrected`);
  if (merged.blocked > 0) parts.push(`${merged.blocked} left as typed`);
  return parts.length ? `${lead} ${parts.join("; ")}.` : lead;
}
