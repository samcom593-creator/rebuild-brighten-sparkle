/**
 * Commissions dashboard (MP-COMMISSIONS-REDO, 2026-11-27): the pure rules behind the Finances > Commissions tab.
 *
 * Sam: "redo the commissions dashboard." Measured first: the old tab reconciled commission_ledger (170 rows for
 * 16 agents, none since 2026-10-10, 166 pending summing to about $440 at 0 to 0.5 percent override rates)
 * against contract estimates, so an agent read footnotes about a dead ledger. There is still no carrier-paid
 * feed (agentlink_commissions 0 rows). What is true: posted production priced at the agent's contract rate,
 * the carrier portal book (Ethos and Chubb) that says whether a policy is in force, pending or lost, carrier
 * chargebacks, and the Ethos production snapshot.
 *
 * One server call, commissions_dashboard(p_agent_id), returns the payload parsed here. Rules:
 *   - estimate amounts are null whenever the contract rate is not on file; the page then shows premium only
 *     and says why, never a default rate dressed as a figure (same rule as before);
 *   - every deal carries a LANE from the carrier book; a carrier without a feed is its own lane, and a deal
 *     the feed has not had time to show is "awaiting", never "not found";
 *   - nothing here is money received; the copy says "estimated" and the footer says what a paid feed would add.
 * Kept free of React and Supabase so the parser, filters, CSV and wording are unit tested.
 */

export type Lane = "in_force" | "pending" | "awaiting_feed" | "unresolved" | "not_in_feed" | "lost" | "no_feed";

export const LANES: Lane[] = ["in_force", "pending", "awaiting_feed", "unresolved", "not_in_feed", "lost", "no_feed"];

export const LANE_META: Record<Lane, { label: string; hint: string; tone: "success" | "info" | "muted" | "warning" | "danger" }> = {
  in_force: { label: "In force", hint: "The carrier shows this policy active.", tone: "success" },
  pending: { label: "Pending with carrier", hint: "The carrier shows it started, pending or at risk.", tone: "info" },
  awaiting_feed: { label: "Too new to check", hint: "Posted in the last 14 days, or after the carrier was last read. No answer yet.", tone: "muted" },
  unresolved: { label: "Carrier status unclear", hint: "The carrier's record could not be matched to this agent from a fresh read.", tone: "warning" },
  not_in_feed: { label: "Not found at the carrier", hint: "The carrier was read after this deal was posted and has no policy with this number.", tone: "warning" },
  lost: { label: "Lost", hint: "The deal or the carrier's record shows this policy was lost.", tone: "danger" },
  no_feed: { label: "Carrier not connected", hint: "This carrier is not read yet, so the status is only what was posted.", tone: "muted" },
};

export interface LaneFigures {
  n: number;
  ap: number;
  /** Null when the contract rate is not on file. */
  est: number | null;
}

export const LOSS_LABELS = {
  abandoned: "Abandoned",
  cancelled: "Cancelled",
  charged_back: "Charged back",
  declined: "Declined",
  lapsed: "Lapsed",
  not_in_force: "Did not go in force",
  not_taken: "Not taken",
  surrendered: "Surrendered",
  withdrawn: "Withdrawn",
} as const;

type LossKind = keyof typeof LOSS_LABELS;

interface LossFigures {
  kind: LossKind;
  count: number;
  known_ap: number | null;
  missing_ap: number;
}

export interface DashboardDeal {
  row_key: string;
  posted_date: string | null;
  client_name: string | null;
  carrier: string | null;
  product: string | null;
  policy_number: string | null;
  annual_premium: number | null;
  est: number | null;
  deal_status: string | null;
  origin: string | null;
  lane: Lane;
  book_carrier: string | null;
  status_bucket: string | null;
  status_raw: string | null;
  status_changed_on: string | null;
  issued_on: string | null;
  lost_on: string | null;
  close_reason: string | null;
  unresolved_reason: string | null;
  loss_kind: LossKind | null;
  loss_detail: string | null;
  loss_observed_on: string | null;
  loss_source: string | null;
}

export interface MonthRow {
  /** "YYYY-MM" */
  month: string;
  deals: number;
  ap: number;
  est: number | null;
  est_in_force: number | null;
  est_pending: number | null;
  est_lost: number | null;
  est_unknown: number | null;
}

export interface Chargeback {
  id: string;
  carrier: string | null;
  source: "comp_ledger" | "debt_outstanding" | "debt_recovery";
  policy_number: string | null;
  amount: number | null;
  original_amount: number | null;
  chargeback_on: string | null;
  reason: string | null;
  status: string | null;
}

interface ChargebackFigures {
  count: number;
  amount: number;
}

interface ChargebackSummary {
  recorded: ChargebackFigures;
  outstanding: Array<{ carrier: string; observed_on: string; amount: number | null; current: boolean }>;
  recoveries: ChargebackFigures | null;
}

export interface EthosFacts {
  snapshot_on: string | null;
  issued_annual_premium: number | null;
  inforce_issued_premium: number | null;
  persistency_m4: number | null;
  persistency_m7: number | null;
  persistency_m13: number | null;
  outstanding_chargeback: number | null;
  on_advanced_pay: boolean | null;
}

export interface CarrierFeed {
  carrier: string;
  last_read_on: string | null;
  state: "unknown" | "failed" | "stale" | "fresh";
}

export interface DashboardKpis {
  mtd_est: number | null;
  mtd_deals: number;
  mtd_ap: number;
  last_month_est: number | null;
  last_month_deals: number;
  ytd_est: number | null;
  ytd_deals: number;
  ytd_ap: number;
  deals_12m: number;
  ap_12m: number;
  est_12m: number | null;
  lanes: Record<Lane, LaneFigures>;
}

export interface CommissionsDashboardData {
  ok: true;
  as_of: string;
  today: string;
  outcomes_since: string;
  agent: {
    agent_id: string;
    name: string;
    npn: string | null;
    rate_pct: number | null;
    rate_provenance: string | null;
    rate_on_file: boolean;
    record_ids: string[];
  };
  kpis: DashboardKpis;
  months: MonthRow[];
  deals: DashboardDeal[];
  losses: LossFigures[];
  chargebacks: Chargeback[];
  chargeback_summary: ChargebackSummary;
  ethos: EthosFacts | null;
  book: { feeds: CarrierFeed[] };
  sources: { commission_ledger_rows: number; paid_feed: boolean };
}

export interface CommissionsDashboardEmpty {
  ok: false;
  reason: string;
  as_of: string;
}

export type CommissionsDashboardPayload = CommissionsDashboardData | CommissionsDashboardEmpty;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function needNumber(v: unknown, field: string): number {
  const n = num(v);
  if (n === null) throw new Error(`The commissions dashboard returned a ${field} that is not a number.`);
  return n;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function laneOf(v: unknown): Lane {
  return typeof v === "string" && (LANES as string[]).includes(v) ? (v as Lane) : "unresolved";
}

function parseLaneFigures(v: unknown, field: string): LaneFigures {
  if (!isRecord(v)) throw new Error(`The commissions dashboard returned no ${field} figures.`);
  return { n: needNumber(v.n, `${field} count`), ap: needNumber(v.ap, `${field} premium`), est: num(v.est) };
}

function parseChargebackFigures(value: unknown, field: string): ChargebackFigures {
  if (!isRecord(value)) throw new Error(`The commissions dashboard returned no ${field} figures.`);
  return { count: needNumber(value.count, `${field} count`), amount: needNumber(value.amount, `${field} amount`) };
}

function parseLossKind(value: unknown): LossKind {
  if (typeof value === "string" && Object.prototype.hasOwnProperty.call(LOSS_LABELS, value)) {
    return value as LossKind;
  }
  throw new Error("The policy history returned an unknown loss reason.");
}

/** Throws on any shape the page does not understand: a wrong read must never render as an empty or zero book. */
export function parseCommissionsDashboard(value: unknown): CommissionsDashboardPayload {
  if (!isRecord(value)) throw new Error("The commissions dashboard returned nothing this page understands.");
  if (value.ok === false) {
    return { ok: false, reason: str(value.reason) ?? "unavailable", as_of: str(value.as_of) ?? "" };
  }
  if (value.ok !== true || !isRecord(value.agent) || !isRecord(value.kpis) || !isRecord(value.kpis.lanes)
      || !Array.isArray(value.months) || !Array.isArray(value.deals) || !Array.isArray(value.chargebacks) || !isRecord(value.book) || !isRecord(value.sources)) {
    throw new Error("The commissions dashboard returned an incomplete result.");
  }
  const a = value.agent;
  const k = value.kpis;
  const feeds = value.book.feeds;
  if (!Array.isArray(feeds)) throw new Error("Carrier feed freshness was not returned.");
  const summary = value.chargeback_summary;
  if (!isRecord(summary) || !Array.isArray(summary.outstanding)) {
    throw new Error("Separate chargeback figures were not returned.");
  }
  if (!Array.isArray(value.losses) || typeof value.outcomes_since !== "string") {
    throw new Error("The policy lifecycle breakdown was not returned.");
  }
  const lanesIn = k.lanes as Record<string, unknown>;
  const lanes = Object.fromEntries(LANES.map((l) => [l, parseLaneFigures(lanesIn[l] ?? { n: 0, ap: 0, est: null }, l)])) as Record<Lane, LaneFigures>;
  const rateOnFile = a.rate_on_file === true;
  return {
    ok: true,
    as_of: str(value.as_of) ?? "",
    today: str(value.today) ?? "",
    outcomes_since: value.outcomes_since,
    agent: {
      agent_id: str(a.agent_id) ?? "",
      name: str(a.name) ?? "",
      npn: str(a.npn),
      rate_pct: num(a.rate_pct),
      rate_provenance: str(a.rate_provenance),
      rate_on_file: rateOnFile,
      record_ids: Array.isArray(a.record_ids) ? a.record_ids.filter((x): x is string => typeof x === "string") : [],
    },
    kpis: {
      mtd_est: num(k.mtd_est), mtd_deals: needNumber(k.mtd_deals, "month-to-date deals"), mtd_ap: needNumber(k.mtd_ap, "month-to-date premium"),
      last_month_est: num(k.last_month_est), last_month_deals: needNumber(k.last_month_deals, "last-month deals"),
      ytd_est: num(k.ytd_est), ytd_deals: needNumber(k.ytd_deals, "year-to-date deals"), ytd_ap: needNumber(k.ytd_ap, "year-to-date premium"),
      deals_12m: needNumber(k.deals_12m, "12-month deals"), ap_12m: needNumber(k.ap_12m, "12-month premium"), est_12m: num(k.est_12m),
      lanes,
    },
    months: value.months.map((m) => {
      if (!isRecord(m) || typeof m.month !== "string") throw new Error("The commissions dashboard returned a month without a key.");
      return {
        month: m.month, deals: needNumber(m.deals, "month deals"), ap: needNumber(m.ap, "month premium"), est: num(m.est),
        est_in_force: num(m.est_in_force), est_pending: num(m.est_pending), est_lost: num(m.est_lost), est_unknown: num(m.est_unknown),
      };
    }),
    losses: value.losses.map((loss) => {
      if (!isRecord(loss)) throw new Error("The policy history returned invalid loss figures.");
      return {
        kind: parseLossKind(loss.kind),
        count: needNumber(loss.count, "loss count"),
        known_ap: loss.known_ap === null ? null : needNumber(loss.known_ap, "recorded premium"),
        missing_ap: needNumber(loss.missing_ap, "missing premium count"),
      };
    }),
    deals: value.deals.map((d) => {
      if (!isRecord(d) || typeof d.row_key !== "string") throw new Error("The commissions dashboard returned a deal without a key.");
      return {
        row_key: d.row_key, posted_date: str(d.posted_date), client_name: str(d.client_name), carrier: str(d.carrier), product: str(d.product),
        policy_number: str(d.policy_number), annual_premium: num(d.annual_premium), est: num(d.est), deal_status: str(d.deal_status), origin: str(d.origin),
        lane: laneOf(d.lane), book_carrier: str(d.book_carrier), status_bucket: str(d.status_bucket), status_raw: str(d.status_raw),
        status_changed_on: str(d.status_changed_on), issued_on: str(d.issued_on), lost_on: str(d.lost_on), close_reason: str(d.close_reason),
        unresolved_reason: str(d.unresolved_reason),
        loss_kind: d.loss_kind == null ? null : parseLossKind(d.loss_kind),
        loss_detail: str(d.loss_detail),
        loss_observed_on: str(d.loss_observed_on),
        loss_source: str(d.loss_source),
      };
    }),
    chargebacks: value.chargebacks.map((r) => {
      if (!isRecord(r) || typeof r.id !== "string"
        || (r.source !== "comp_ledger" && r.source !== "debt_outstanding" && r.source !== "debt_recovery")) {
        throw new Error("The commissions dashboard returned a chargeback without a source or key.");
      }
      return {
        id: r.id, carrier: str(r.carrier), source: r.source, policy_number: str(r.policy_number),
        amount: num(r.amount), original_amount: num(r.original_amount),
        chargeback_on: str(r.chargeback_on), reason: str(r.reason), status: str(r.status),
      };
    }),
    chargeback_summary: {
      recorded: parseChargebackFigures(summary.recorded, "recorded chargeback"),
      outstanding: summary.outstanding.map((balance) => {
        if (!isRecord(balance) || typeof balance.carrier !== "string"
          || typeof balance.observed_on !== "string" || typeof balance.current !== "boolean") {
          throw new Error("The commissions dashboard returned an invalid debt balance.");
        }
        const amount = balance.amount === null ? null : needNumber(balance.amount, "debt balance");
        return { carrier: balance.carrier, observed_on: balance.observed_on, amount, current: balance.current && amount !== null };
      }),
      recoveries: summary.recoveries === null ? null : parseChargebackFigures(summary.recoveries, "recovery"),
    },
    ethos: isRecord(value.ethos) ? {
      snapshot_on: str(value.ethos.snapshot_on), issued_annual_premium: num(value.ethos.issued_annual_premium),
      inforce_issued_premium: num(value.ethos.inforce_issued_premium), persistency_m4: num(value.ethos.persistency_m4),
      persistency_m7: num(value.ethos.persistency_m7), persistency_m13: num(value.ethos.persistency_m13),
      outstanding_chargeback: num(value.ethos.outstanding_chargeback), on_advanced_pay: typeof value.ethos.on_advanced_pay === "boolean" ? value.ethos.on_advanced_pay : null,
    } : null,
    book: {
      feeds: feeds.map((feed) => {
        if (!isRecord(feed) || typeof feed.carrier !== "string"
          || (feed.state !== "unknown" && feed.state !== "failed" && feed.state !== "stale" && feed.state !== "fresh")) {
          throw new Error("The commissions dashboard returned an invalid carrier feed status.");
        }
        const lastRead = str(feed.last_read_on);
        if ((feed.state === "fresh" || feed.state === "stale") && !lastRead) {
          throw new Error("The commissions dashboard returned a carrier feed without its read date.");
        }
        return { carrier: feed.carrier, last_read_on: lastRead, state: feed.state };
      }),
    },
    sources: {
      commission_ledger_rows: num(value.sources.commission_ledger_rows) ?? 0,
      paid_feed: value.sources.paid_feed === true,
    },
  };
}

export function money(value: number | null | undefined, digits = 0): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "$0";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * The full first year of an estimate (Sam, 2026-12-09: the full year is the headline, the advance the smaller
 * line). est is what the deal pays when it posts; its full year is premium x the contract rate. null stays null.
 */
export function fullEst(ap: number | null | undefined, est: number | null, rate: number | null): number | null {
  if (est === null || rate === null || ap === null || ap === undefined || !Number.isFinite(ap)) return est;
  return (ap * rate) / 100;
}

/** An estimate figure, or the honest word when the rate is not on file. */
export function estText(value: number | null, rateOnFile: boolean): string {
  if (!rateOnFile) return "Rate not on file";
  if (value === null) return "$0";
  return money(value);
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function monthShort(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
}

export function shortDate(dateIso: string | null | undefined): string {
  if (!dateIso) return "";
  const t = Date.parse(`${dateIso.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** One line for the rate: what it is and where it came from. */
/** `own`: the agent is reading their own page, so it speaks to them and leaves out where the rate was recorded. */
export function rateSentence(agent: Pick<CommissionsDashboardData["agent"], "rate_pct" | "rate_provenance" | "rate_on_file">, own = false): string {
  if (!agent.rate_on_file || agent.rate_pct === null) {
    return "Contract rate not on file. Premium is shown; estimated commission is hidden until an admin records the rate.";
  }
  // An estimate is what the deal pays when it posts (the server applies the advance). Managers read the second
  // line for their team, so neither names the advance or its length.
  // Full-year headline (2026-12-09): the big figure is premium x rate; the smaller Advance line is the estimate.
  // Sam 2026-12-18: an agent's own page never states their comp percentage.
  if (own) return "Each figure is the deal's full first year on your contract; the smaller Advance line is what it pays you when it posts, before the carrier pays, adjusts or charges back.";
  const source = agent.rate_provenance && agent.rate_provenance !== "unknown" ? ` (${agent.rate_provenance.replace(/_/g, " ")})` : "";
  return `Contract rate ${agent.rate_pct}%${source}. Figures are each deal's full first year; the smaller Advance line is what it pays when it posts, before carrier payment, adjustments or chargebacks.`;
}

export function bookFreshnessSentence(feed: CarrierFeed): string {
  const date = shortDate(feed.last_read_on);
  const read = date ? `Last successful read ${date}.` : "Awaiting the first successful read.";
  if (feed.state === "failed") return `${feed.carrier} portal refresh failed. ${read}`;
  if (feed.state === "stale") return `${feed.carrier} portal data is stale. ${read}`;
  return `${feed.carrier} portal. ${read}`;
}

const feedKey = (carrier: string) => { const k = carrier.trim().toLowerCase(); return k === "chubb" ? "combined" : k; };

/**
 * A status that comes from a carrier whose latest read failed or went stale is the status from the last good
 * read, so the page dates it. null when the carrier is current or the deal carries no carrier status.
 */
export function lastKnownNote(deal: Pick<DashboardDeal, "book_carrier" | "carrier">, feeds: readonly CarrierFeed[]): string | null {
  if (!deal.book_carrier) return null;
  const feed = feeds.find((f) => feedKey(f.carrier) === feedKey(deal.book_carrier ?? "") || feedKey(f.carrier) === feedKey(deal.carrier ?? ""));
  if (!feed || (feed.state !== "failed" && feed.state !== "stale")) return null;
  const date = shortDate(feed.last_read_on);
  return date ? `Status as of ${date}, the carrier's last good read.` : null;
}

const PORTAL_REASON_LABELS = new Map([
  ["feed_unknown", "Awaiting the carrier's first successful refresh."],
  ["feed_failed", "The carrier's latest refresh failed."],
  ["feed_stale", "The carrier feed is stale."],
  ["missing_policy", "The deal needs a policy number."],
  ["identity_unverified", "The carrier policy could not be verified for this agent."],
  ["policy_not_observed", "The policy was last seen before the latest carrier refresh."],
  ["status_unknown", "The carrier has not provided a recognized status."],
]);

export function unresolvedPolicySentence(reason: string | null): string {
  return PORTAL_REASON_LABELS.get(reason ?? "") ?? "Awaiting verified carrier information.";
}

export interface DealFilter {
  /** "YYYY-MM" or null for every month. */
  month: string | null;
  lane: Lane | "all";
  search: string;
}

export const EMPTY_DEAL_FILTER: DealFilter = { month: null, lane: "all", search: "" };

export function filterDeals(deals: readonly DashboardDeal[], f: DealFilter): DashboardDeal[] {
  const q = f.search.trim().toLowerCase();
  return deals.filter((d) => {
    if (f.month && (d.posted_date ?? "").slice(0, 7) !== f.month) return false;
    if (f.lane !== "all" && d.lane !== f.lane) return false;
    if (!q) return true;
    return [d.client_name, d.carrier, d.product, d.policy_number].some((v) => (v ?? "").toLowerCase().includes(q));
  });
}

export function sumEst(deals: readonly DashboardDeal[]): number | null {
  let any = false;
  let total = 0;
  for (const d of deals) {
    if (d.est !== null) { any = true; total += d.est; }
  }
  return any ? total : null;
}

export function sumAp(deals: readonly DashboardDeal[]): number {
  return deals.reduce((t, d) => t + (d.annual_premium ?? 0), 0);
}

function csvCell(v: string | number | null | undefined): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

export function dealsCsv(deals: readonly DashboardDeal[], rateOnFile: boolean): string {
  const head = ["deal_date", "client", "carrier", "product", "policy_number", "annual_premium", "estimated_commission", "status", "carrier_status", "issued_on", "lost_on", "carrier_verification", "recorded_loss", "loss_observed_on"];
  const lines = deals.map((d) => [
    d.posted_date, d.client_name, d.carrier, d.product, d.policy_number, d.annual_premium,
    rateOnFile ? d.est : "", LANE_META[d.lane].label, d.status_raw ?? d.status_bucket, d.issued_on, d.lost_on,
    d.lane === "unresolved" || d.unresolved_reason ? unresolvedPolicySentence(d.unresolved_reason) : "",
    d.loss_kind ? LOSS_LABELS[d.loss_kind] : "", d.loss_observed_on,
  ].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\n");
}

/** Lanes in the order the strip shows them, dropping the ones with nothing in them. */
export function laneStrip(lanes: Record<Lane, LaneFigures>): Array<{ lane: Lane } & LaneFigures> {
  return LANES.map((lane) => ({ lane, ...lanes[lane] })).filter((x) => x.n > 0);
}

/** What the paid column would say today: the honest footer. */
export function paidFeedSentence(sources: CommissionsDashboardData["sources"]): string {
  if (sources.paid_feed) return "Paid amounts come from carrier statements.";
  const ledger = sources.commission_ledger_rows > 0
    ? ` The older commission ledger (${sources.commission_ledger_rows} row${sources.commission_ledger_rows === 1 ? "" : "s"} for this record) recorded no payments and is not shown.`
    : "";
  return `No carrier statement feed is connected yet, so nothing here is money received.${ledger}`;
}
