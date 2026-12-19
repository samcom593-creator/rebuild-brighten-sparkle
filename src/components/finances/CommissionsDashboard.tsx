/**
 * Commissions dashboard (MP-COMMISSIONS-REDO, 2026-11-27). The Finances > Commissions tab.
 *
 * One server call, commissions_dashboard(p_agent_id), gives the whole page: KPI tiles priced at the agent's
 * contract rate, every posted deal with the carrier portal's verdict on it (in force, pending, lost, awaiting the
 * feed, not found, no feed), twelve months of estimates, carrier chargebacks and the Ethos production snapshot.
 * Rules the page keeps: estimates are hidden, not defaulted, when the rate is not on file; a failed read is an
 * error with Retry, never an empty book; nothing shown is money received, and the footer says so.
 * Admins and managers can read another agent they are allowed to see (the server checks apex_can_read_agent).
 * The pure rules (parsing, filters, CSV, wording) live in src/lib/commissionsDashboard.ts.
 */
import { carrierStatusWords } from "@/lib/carrierStatusWords";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw, Search } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { IncomeGoalTracker } from "@/components/dashboard/IncomeGoalTracker";
import { useAuth } from "@/hooks/useAuth";
import { useIsPhone } from "@/hooks/useIsPhone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  EMPTY_DEAL_FILTER, LANE_META, LOSS_LABELS, bookFreshnessSentence, dealsCsv, estText, filterDeals, fullEst, laneStrip, lastKnownNote, money, monthLabel, monthShort,
  paidFeedSentence, parseCommissionsDashboard, rateSentence, shortDate, unresolvedPolicySentence,
  type CarrierFeed, type CommissionsDashboardData, type DealFilter, type Lane,
} from "@/lib/commissionsDashboard";

const INITIAL_ROWS = 100;
/** A phone shows a short stack of deals first: the full table made the tab 15,000 px tall, scrolling sideways. */
const PHONE_ROWS = 10;

const TONE_CLASSES: Record<(typeof LANE_META)[Lane]["tone"], string> = {
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  info: "border-cyan-500/40 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200",
  muted: "border-border bg-muted/40 text-muted-foreground",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  danger: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200",
};

const AP_FILL = "hsl(var(--primary))";

const CHARGEBACK_SOURCE_LABELS = {
  comp_ledger: "Recorded chargeback",
  debt_outstanding: "Debt balance",
  debt_recovery: "Recovery",
};

interface AgentOption { id: string; display_name: string | null }

function downloadCsv(filename: string, body: string) {
  const blob = new Blob([body], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function LaneBadge({ lane }: { lane: Lane }) {
  const meta = LANE_META[lane];
  return <span title={meta.hint} className={cn("inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold", TONE_CLASSES[meta.tone])}>{meta.label}</span>;
}

/** The one line under a deal's outcome badge on a phone: the most useful thing known about it. */
function dealNote(d: CommissionsDashboardData["deals"][number], feeds: readonly CarrierFeed[]): string | null {
  const asOf = lastKnownNote(d, feeds);
  if (d.loss_kind) return [LOSS_LABELS[d.loss_kind], d.loss_observed_on ? shortDate(d.loss_observed_on) : null, d.loss_detail, asOf].filter(Boolean).join(" · ");
  if (d.lane === "unresolved" || d.unresolved_reason) return unresolvedPolicySentence(d.unresolved_reason);
  const status = [d.status_raw, d.issued_on ? `issued ${shortDate(d.issued_on)}` : null, d.lost_on ? `lost ${shortDate(d.lost_on)}` : null, d.close_reason, asOf].filter(Boolean).join(" · ");
  return status || null;
}

/**
 * Pure presentation of a parsed payload; the data component below feeds it.
 * `own`: the agent is reading their own page. `summary` false: the money card above already shows the month,
 * the year and the monthly chart, so the tiles and the chart here would only repeat it.
 */
/** Every persistency figure the portal gave is 80% or better (and at least one was given). */
export function strongPersistency(ethos: { persistency_m4: number | null; persistency_m7: number | null; persistency_m13: number | null }): boolean {
  const given = [ethos.persistency_m4, ethos.persistency_m7, ethos.persistency_m13].filter((p): p is number => p !== null);
  return given.length > 0 && given.every((p) => p >= 0.8);
}

export function CommissionsDashboardView({ data, onViewPolicies, onRefresh, refreshing, own = false, summary = true, fullView = true }: {
  data: CommissionsDashboardData;
  onViewPolicies?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  own?: boolean;
  summary?: boolean;
  /**
   * Admins and managers (the agent pickers) keep the chargeback ledger, portal debt and every persistency figure.
   * Sam 2026-12-18: an agent reading their own page gets forward copy, persistency only when it is 80% or better,
   * and one Review policies action in place of the chargeback ledger.
   */
  fullView?: boolean;
}) {
  const [filter, setFilter] = useState<DealFilter>(EMPTY_DEAL_FILTER);
  const [visibleCount, setVisibleCount] = useState(INITIAL_ROWS);
  const [phoneCount, setPhoneCount] = useState(PHONE_ROWS);
  const phone = useIsPhone();
  const rateOnFile = data.agent.rate_on_file;
  const filtered = useMemo(() => filterDeals(
    filter.lane === "all" ? data.deals : data.deals.filter((deal) => (deal.posted_date ?? "") >= data.outcomes_since),
    filter,
  ), [data.deals, data.outcomes_since, filter]);
  const strip = useMemo(() => laneStrip(data.kpis.lanes), [data.kpis.lanes]);
  const monthsWithDeals = useMemo(() => Array.from(new Set(
    data.deals.flatMap((deal) => deal.posted_date ? [deal.posted_date.slice(0, 7)] : []),
  )).sort().reverse(), [data.deals]);
  const rate = data.agent.rate_pct;
  // Full first year is the headline everywhere on this tab; the estimate the server sends is the advance line.
  const full = (ap: number | null | undefined, est: number | null) => fullEst(ap, est, rate);
  const chartRows = useMemo(() => data.months.map((m) => ({
    label: monthShort(m.month), ap: m.ap, est: fullEst(m.ap, m.est, rate) ?? 0,
  })), [data.months, rate]);
  const lastMonthAp = data.months.length > 1 ? data.months[data.months.length - 2].ap : null;
  const filterActive = filter.month !== null || filter.lane !== "all" || filter.search !== "";
  const restart = () => { setVisibleCount(INITIAL_ROWS); setPhoneCount(PHONE_ROWS); };
  const setLane = (lane: Lane | "all") => { setFilter((f) => ({ ...f, lane: f.lane === lane ? "all" : lane })); restart(); };
  const tiles = [
    { label: "This month", value: estText(full(data.kpis.mtd_ap, data.kpis.mtd_est), rateOnFile), advance: data.kpis.mtd_est, detail: `${data.kpis.mtd_deals.toLocaleString()} ${data.kpis.mtd_deals === 1 ? "deal" : "deals"} · ${money(data.kpis.mtd_ap)} premium`, color: "text-emerald-700 dark:text-emerald-300" },
    { label: "Last month", value: estText(full(lastMonthAp, data.kpis.last_month_est), rateOnFile), advance: data.kpis.last_month_est, detail: `${data.kpis.last_month_deals.toLocaleString()} ${data.kpis.last_month_deals === 1 ? "deal" : "deals"}`, color: "text-cyan-700 dark:text-cyan-300" },
    { label: "Year to date", value: estText(full(data.kpis.ytd_ap, data.kpis.ytd_est), rateOnFile), advance: data.kpis.ytd_est, detail: `${data.kpis.ytd_deals.toLocaleString()} ${data.kpis.ytd_deals === 1 ? "deal" : "deals"} · ${money(data.kpis.ytd_ap)} premium`, color: "text-foreground" },
    { label: "Last 12 months", value: estText(full(data.kpis.ap_12m, data.kpis.est_12m), rateOnFile), advance: data.kpis.est_12m, detail: `${data.kpis.deals_12m.toLocaleString()} ${data.kpis.deals_12m === 1 ? "deal" : "deals"} · ${money(data.kpis.ap_12m)} premium`, color: "text-foreground" },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="galaxy-heading text-2xl font-bold">{own || !data.agent.name ? "Your deals and what they pay" : `${data.agent.name}'s commissions`}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{rateSentence(data.agent, own)}</p>
        </div>
        {onRefresh && (
          <Button type="button" variant="outline" size="sm" onClick={onRefresh} disabled={refreshing} aria-label="Refresh commissions">
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} aria-hidden /> Refresh
          </Button>
        )}
      </div>

      {summary && <section aria-label="Estimated commission" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Estimated commission</h3>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {tiles.map((tile) => (
            <div key={tile.label} className="min-w-0 rounded-xl border-2 border-border bg-card p-3 sm:p-5">
              <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground sm:text-sm">{tile.label}</p>
              <p className={cn("galaxy-stat mt-2 break-words font-black italic tabular-nums sm:mt-3", rateOnFile ? "text-2xl sm:text-4xl" : "text-base not-italic sm:text-xl", tile.color)}>{tile.value}</p>
              {rateOnFile && tile.advance !== null && <p className="mt-1 text-xs font-semibold tabular-nums text-muted-foreground sm:text-sm">Advance {money(tile.advance)}</p>}
              <p className="mt-2 text-xs text-muted-foreground sm:mt-3 sm:text-sm">{tile.detail}</p>
            </div>
          ))}
        </div>
      </section>}

      <section aria-label="Where your deals stand, last 12 months" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Where {own ? "your" : "the"} deals stand, last 12 months <span className="font-normal text-muted-foreground">· tap one to list them</span></h3>
        <div className="flex flex-wrap gap-2">
          {strip.map((item) => {
            const meta = LANE_META[item.lane];
            const pressed = filter.lane === item.lane;
            return (
              <button key={item.lane} type="button" aria-pressed={pressed} title={meta.hint} onClick={() => setLane(item.lane)}
                className={cn("min-h-11 rounded-lg border px-3 py-2 text-left text-sm transition", TONE_CLASSES[meta.tone], pressed && "ring-2 ring-foreground/60")}>
                <span className="font-bold">{meta.label}</span>
                <span className="ml-2 tabular-nums">{item.n.toLocaleString()}</span>
              </button>
            );
          })}
          {strip.length === 0 && <p className="text-sm text-muted-foreground">{fullView ? "No deals in the last 12 months." : "Your first posted deal appears here."}</p>}
        </div>
      </section>

      {data.losses.length > 0 && <section aria-label="Lost business" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Lost business by reason</h3>
        {(
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {data.losses.map((loss) => (
              <div key={loss.kind} className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
                <dt className="font-medium">{LOSS_LABELS[loss.kind]}</dt>
                <dd className="text-muted-foreground">
                  {loss.count.toLocaleString()} {loss.count === 1 ? "policy" : "policies"}
                  {loss.known_ap === null ? " · premium unavailable" : ` · ${money(loss.known_ap, 2)} recorded premium`}
                  {loss.known_ap !== null && loss.missing_ap > 0 && ` · ${loss.missing_ap.toLocaleString()} without premium`}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>}

      {summary && data.months.some((m) => m.deals > 0) && (
        <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Twelve months of estimated commission">
          <p className="text-sm font-semibold text-foreground">{rateOnFile ? "First-year commission by month" : "Premium by month"}</p>
          <div className="mt-3 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} tickFormatter={(v: number) => money(v)} width={72} />
                <ChartTooltip formatter={(v: number) => money(v)} />
                <Bar dataKey={rateOnFile ? "est" : "ap"} name={rateOnFile ? "First-year commission" : "Annual premium"} fill={AP_FILL} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <section className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Deals">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="galaxy-heading text-xl font-bold">Deals</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {filtered.length.toLocaleString()} of {data.deals.length.toLocaleString()} deals
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <label className="sr-only" htmlFor="commissions-month">Month</label>
            <select id="commissions-month" className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm sm:flex-none" value={filter.month ?? "all"}
              onChange={(e) => { setFilter((f) => ({ ...f, month: e.target.value === "all" ? null : e.target.value })); restart(); }}>
              <option value="all">Every month</option>
              {monthsWithDeals.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
            <div className="relative order-last w-full sm:order-none sm:w-auto">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input aria-label="Search deals" placeholder="Client, carrier, policy number" className="h-11 w-full pl-9 text-base sm:w-64 sm:text-sm" value={filter.search}
                onChange={(e) => { setFilter((f) => ({ ...f, search: e.target.value })); restart(); }} />
            </div>
            {filterActive && <Button type="button" variant="ghost" className="h-11" onClick={() => { setFilter(EMPTY_DEAL_FILTER); restart(); }}>Clear</Button>}
            <Button type="button" variant="outline" className="h-11" disabled={filtered.length === 0}
              onClick={() => downloadCsv(`commissions-${data.today}.csv`, dealsCsv(filtered, rateOnFile))}>
              <Download className="h-4 w-4" aria-hidden /> CSV
            </Button>
          </div>
        </div>
        {filtered.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            {data.deals.length === 0 ? (fullView ? "No deals in the last 13 months." : "Your first posted deal appears here.") : "No deals match these filters."}
          </p>
        ) : phone ? (
          <>
            <ul aria-label="Deals" className="divide-y divide-border border-t border-border">
              {filtered.slice(0, phoneCount).map((d) => (
                <li key={d.row_key} className="space-y-1.5 py-3 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 break-words text-base font-bold">{d.client_name || "No name on the deal"}</p>
                    <p className="shrink-0 text-base font-bold tabular-nums">
                      {rateOnFile ? (d.est === null ? "No estimate" : money(full(d.annual_premium, d.est))) : (d.annual_premium === null ? "No premium" : money(d.annual_premium))}
                      {rateOnFile && d.est !== null && <span className="block text-xs font-semibold text-muted-foreground">Advance {money(d.est)}</span>}
                    </p>
                  </div>
                  <p className="break-words text-muted-foreground">
                    {[shortDate(d.posted_date) || "No date", d.carrier, d.product, rateOnFile && d.annual_premium !== null ? `${money(d.annual_premium)} premium` : null].filter(Boolean).join(" · ")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <LaneBadge lane={d.lane} />
                    {d.policy_number && <span className="break-all font-mono text-xs text-muted-foreground">{d.policy_number}</span>}
                  </div>
                  {dealNote(d, data.book.feeds) && <p className="text-xs text-muted-foreground">{dealNote(d, data.book.feeds)}</p>}
                </li>
              ))}
            </ul>
            {filtered.length > phoneCount && (
              <Button type="button" variant="outline" className="w-full" onClick={() => setPhoneCount((n) => n + PHONE_ROWS)}>
                Show {Math.min(PHONE_ROWS, filtered.length - phoneCount)} more of {filtered.length.toLocaleString()} deals
              </Button>
            )}
          </>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Deal date</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Carrier · product</TableHead>
                  <TableHead>Policy</TableHead>
                  <TableHead className="text-right">Premium</TableHead>
                  {rateOnFile && <TableHead className="text-right">First year</TableHead>}
                  <TableHead className="min-w-[15rem]">Policy outcome</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.slice(0, visibleCount).map((d) => (
                  <TableRow key={d.row_key}>
                    <TableCell className="whitespace-nowrap tabular-nums">{shortDate(d.posted_date) || "No date"}</TableCell>
                    <TableCell className="font-medium">{d.client_name || "No name on the deal"}</TableCell>
                    <TableCell>{[d.carrier, d.product].filter(Boolean).join(" · ") || "Not recorded"}</TableCell>
                    <TableCell className="font-mono text-xs">{d.policy_number || "Not on file"}</TableCell>
                    <TableCell className="text-right tabular-nums">{d.annual_premium === null ? "Not recorded" : money(d.annual_premium)}</TableCell>
                    {rateOnFile && <TableCell className="text-right tabular-nums">{d.est === null ? "Not recorded" : <>{money(full(d.annual_premium, d.est))}<span className="block text-xs font-semibold text-muted-foreground">Advance {money(d.est)}</span></>}</TableCell>}
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <LaneBadge lane={d.lane} />
                        {d.loss_kind && (
                          <span className="text-xs text-muted-foreground">
                            {LOSS_LABELS[d.loss_kind]}
                            {d.loss_source === "carrier_portal" && " · carrier observation"}
                            {d.loss_observed_on && ` · ${shortDate(d.loss_observed_on)}`}
                            {d.loss_detail && ` · ${d.loss_detail}`}
                          </span>
                        )}
                        {(d.lane === "unresolved" || d.unresolved_reason) && (
                          <span className="text-xs text-muted-foreground">{unresolvedPolicySentence(d.unresolved_reason)}</span>
                        )}
                        {(d.status_raw || d.issued_on || d.lost_on) && (
                          <span className="text-xs text-muted-foreground">
                            {carrierStatusWords(d.status_raw)}{d.issued_on ? ` · issued ${shortDate(d.issued_on)}` : ""}{d.lost_on ? ` · lost ${shortDate(d.lost_on)}` : ""}{d.close_reason ? ` · ${d.close_reason}` : ""}
                          </span>
                        )}
                        {lastKnownNote(d, data.book.feeds) && <span className="text-xs text-muted-foreground">{lastKnownNote(d, data.book.feeds)}</span>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {filtered.length > visibleCount && (
              <Button type="button" variant="outline" className="mt-3" onClick={() => setVisibleCount(filtered.length)}>Show all {filtered.length.toLocaleString()} deals</Button>
            )}
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {!fullView && (data.chargebacks.length > 0 || data.chargeback_summary.outstanding.length > 0) && onViewPolicies && (
          <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Keep your policies paying">
            <h3 className="text-sm font-bold text-foreground">Keep your policies paying</h3>
            <p className="mt-2 text-sm text-muted-foreground">A quick call to a client with a payment to fix keeps that policy paying you.</p>
            <Button type="button" variant="outline" className="mt-3" onClick={onViewPolicies}>Review policies</Button>
          </section>
        )}
        {fullView && <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Carrier chargebacks">
          <h3 className="text-sm font-bold text-foreground">Carrier chargebacks</h3>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-muted-foreground">Chargebacks on record</dt>
              <dd className="font-semibold tabular-nums">
                {data.chargeback_summary.recorded.count
                  ? `${money(data.chargeback_summary.recorded.amount, 2)} across ${data.chargeback_summary.recorded.count.toLocaleString()} transactions`
                  : "None on record"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Owed back to a carrier</dt>
              {data.chargeback_summary.outstanding.length === 0 && <dd className="font-semibold">None on record</dd>}
              {data.chargeback_summary.outstanding.map((balance) => (
                <dd key={balance.carrier}>
                  <span className="font-semibold tabular-nums">
                    {balance.carrier} · {balance.amount === null ? "Amount unverified" : money(balance.amount, 2)}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {balance.current ? "Carrier balance" : "Last reported balance"} as of {shortDate(balance.observed_on)}.
                    {!balance.current && " Current balance unavailable."}
                  </span>
                </dd>
              ))}
            </div>
            {data.chargeback_summary.recoveries && <div>
              <dt className="text-muted-foreground">Recovered so far</dt>
              <dd className="font-semibold tabular-nums">{money(data.chargeback_summary.recoveries.amount, 2)}</dd>
            </div>}
          </dl>
          {data.chargebacks.length > 0 && (
            <ul className="mt-3 divide-y divide-border text-sm">
              {data.chargebacks.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{[CHARGEBACK_SOURCE_LABELS[c.source], c.carrier, c.policy_number, c.reason].filter(Boolean).join(" · ")}</span>
                  <span className="tabular-nums">{c.amount === null ? "Amount not given" : money(c.amount, 2)}{c.status ? ` · ${c.status}` : ""}{c.chargeback_on ? ` · ${shortDate(c.chargeback_on)}` : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </section>}
        <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Ethos production snapshot">
          <p className="text-sm font-bold text-muted-foreground">Ethos production, from the Ethos portal</p>
          {data.ethos ? (
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-muted-foreground">Issued annual premium</dt><dd className="text-xl font-bold tabular-nums">{data.ethos.issued_annual_premium === null ? "Not given" : money(data.ethos.issued_annual_premium)}</dd></div>
              <div><dt className="text-muted-foreground">In force</dt><dd className="text-xl font-bold tabular-nums">{data.ethos.inforce_issued_premium === null ? "Not given" : money(data.ethos.inforce_issued_premium)}</dd></div>
              {(fullView || strongPersistency(data.ethos)) && <div><dt className="text-muted-foreground">Persistency (4 / 7 / 13 mo)</dt><dd className="font-semibold tabular-nums">{[data.ethos.persistency_m4, data.ethos.persistency_m7, data.ethos.persistency_m13].map((p) => p === null ? "n/a" : `${Math.round(p * 100)}%`).join(" / ")}</dd></div>}
              {fullView && <div><dt className="text-muted-foreground">Outstanding debt in portal snapshot</dt><dd className="font-semibold tabular-nums">{data.ethos.outstanding_chargeback === null ? "Not given" : money(data.ethos.outstanding_chargeback, 2)}</dd></div>}
              <div className="col-span-2 text-xs text-muted-foreground">Snapshot {data.ethos.snapshot_on ? shortDate(data.ethos.snapshot_on) : "date not given"}{data.ethos.on_advanced_pay === null ? "" : data.ethos.on_advanced_pay ? " · on advanced pay" : " · as-earned"}. Portal totals can include a downline.</div>
            </dl>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">{data.agent.npn ? "Ethos has no production summary under this NPN yet." : "No NPN is on file here, so Ethos cannot be matched."}</p>
          )}
        </section>
      </div>

      <footer className="space-y-1 text-xs text-muted-foreground">
        {data.book.feeds.map((feed) => <p key={feed.carrier}>{bookFreshnessSentence(feed)}</p>)}
        {data.book.feeds.length === 0 && <p>No carrier feeds are configured.</p>}
        <p>{paidFeedSentence(data.sources)}</p>
        {onViewPolicies && <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={onViewPolicies}>Open the policy book for every carrier record</Button>}
      </footer>
    </div>
  );
}

function AgentPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { user } = useAuth();
  const agents = useQuery({
    queryKey: ["commissions-dashboard-agents", user?.id],
    enabled: Boolean(user),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<AgentOption[]> => {
      const { data, error } = await supabase.from("agents").select("id, display_name").neq("status", "terminated").order("display_name").limit(1000);
      if (error) throw error;
      return (data ?? []) as AgentOption[];
    },
  });
  if (agents.isError) return <p role="alert" className="text-xs text-destructive">The agent list could not load; showing your own record.</p>;
  if (!agents.data || agents.data.length < 2) return null;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="commissions-agent" className="text-sm font-semibold">Viewing</label>
      <select id="commissions-agent" className="h-11 max-w-xs rounded-md border border-input bg-background px-3 text-sm" value={value ?? "me"} onChange={(e) => onChange(e.target.value === "me" ? null : e.target.value)}>
        <option value="me">My own record</option>
        {agents.data.filter((a) => a.display_name).map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}
      </select>
    </div>
  );
}

/** `summary` false: Finances shows the money card above, which already carries the totals and the monthly chart. */
export function CommissionsDashboard({ embedded, onViewPolicies, summary = true }: { embedded?: boolean; onViewPolicies?: () => void; summary?: boolean }) {
  const { user, isAdmin, isManager } = useAuth();
  const [agentId, setAgentId] = useState<string | null>(null);
  const [planningOpen, setPlanningOpen] = useState(false);
  const canPick = Boolean(isAdmin || isManager);
  const query = useQuery({
    queryKey: ["commissions-dashboard", user?.id, agentId],
    enabled: Boolean(user),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("commissions_dashboard" as never, { p_agent_id: agentId } as never);
      if (error) throw error;
      return parseCommissionsDashboard(data);
    },
  });
  const payload = query.data;
  const isEmpty = payload !== undefined && payload.ok === false;
  const presentation = describeQuery(query);
  return (
    <div className={cn("space-y-4", !embedded && "page-enter mx-auto w-full max-w-7xl px-4 pb-24 sm:px-6")}>
      {canPick && <AgentPicker value={agentId} onChange={setAgentId} />}
      {!agentId && payload?.ok && payload.agent.agent_id && (
        <details className="rounded-lg border border-border bg-card" onToggle={event => setPlanningOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer px-4 py-3 font-semibold">Plan my income goal</summary>
          {planningOpen && <IncomeGoalTracker agentId={payload.agent.agent_id} />}
        </details>
      )}
      <QueryState
        {...presentation}
        status={isEmpty ? "empty" : presentation.status}
        label="commissions"
        onRetry={() => void query.refetch()}
        asOf={query.dataUpdatedAt}
        title={agentId ? "That agent has no commission record" : "No agent record is linked to this login"}
        body={agentId ? "The record exists but has no production in the last 13 months, or it is not linked to a producer." : "Ask your manager to link your agent record; until then there is nothing to price."}
      >
        {payload?.ok && <CommissionsDashboardView data={payload} onViewPolicies={onViewPolicies} onRefresh={() => void query.refetch()} refreshing={query.isFetching}
          own={!agentId} summary={summary || Boolean(agentId)} fullView={canPick} />}
      </QueryState>
    </div>
  );
}
