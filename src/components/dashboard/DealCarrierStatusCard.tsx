import { Link } from "react-router-dom";
import { postedDealId } from "@/lib/productionBook";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { openAgentProfile } from "@/stores/agentProfileDrawer";
import { cn } from "@/lib/utils";
import { statusKeyLabel } from "@/lib/bookStanding";
import { useRolePreview } from "@/hooks/useRolePreview";

// MP-CARRIER-BOOK-TRUTH — Sam, 2026-11-24: "on the dashboard it shows for each deal which
// carrier it went to, and the status of the deal, whether it's approved." One read:
// dashboard_deal_status(p_start, p_end) — every deal in the window (including deals the
// carrier says were never placed, flagged not counted) with its live carrier status.
// Scoped in the database: owner/admin everyone, a leader their tree, an agent themselves.

export interface DealStatusRow {
  key: string;
  agent_id: string | null;
  agent: string | null;
  client: string | null;
  carrier: string | null;
  underwriter: string | null;
  product: string | null;
  policy_number: string | null;
  annual_premium: number | null;
  posted_date: string;
  counted: boolean;
  from_portal: boolean;
  comp_split?: boolean;
  portal_agent?: string | null;
  split_share_pending?: boolean;
  bucket: string;
  label: string;
  status_raw: string | null;
  recorded_status?: string | null;
  changed_on: string | null;
  close_reason: string | null;
}

const PERIODS = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "last30", label: "Last 30 days" },
] as const;
type PeriodKey = (typeof PERIODS)[number]["key"];
type CarrierFeed = { carrier: string; last_success: string | null; latest_failed: boolean };

const FILTERS: Array<{ key: string; label: string; match: (b: string) => boolean }> = [
  { key: "all", label: "All", match: () => true },
  { key: "approved", label: "Approved", match: (b) => b === "active" || b === "claim" },
  { key: "submitted", label: "Submitted", match: (b) => b === "pending" },
  { key: "trouble", label: "At risk / charged back", match: (b) => b === "at_risk" || b === "lapsed" },
  { key: "not_placed", label: "Never placed", match: (b) => b === "not_taken" || b === "declined" || b === "abandoned" || b === "withdrawn" },
  { key: "missing", label: "Not in portal", match: (b) => b === "missing" || b === "not_found" },
];

// Sam 2026-12-18: an agent's own deal list is a service list, not a loss table. Agents see
// their placed and pending deals plus one action chip ("Policies to save"); never-placed,
// not-counted and possible-double-post rows, feed health and strike-through premium stay on
// the owner and manager view of this card (and on BookOfBusiness / ChargebackWatch).
const NOT_PLACED = new Set(["not_taken", "declined", "abandoned", "withdrawn"]);
const AGENT_FILTERS: Array<{ key: string; label: string; match: (b: string) => boolean }> = [
  { key: "all", label: "All", match: () => true },
  { key: "approved", label: "Approved", match: (b) => b === "active" || b === "claim" },
  { key: "submitted", label: "Submitted", match: (b) => b === "pending" },
  { key: "save", label: "Policies to save", match: (b) => b === "at_risk" || b === "lapsed" },
];
const AGENT_LABEL: Record<string, string> = {
  at_risk: "Save this policy",
  lapsed: "Save this policy",
  missing: "Confirm with carrier",
  not_found: "Waiting on carrier",
  no_feed: "Posted",
};
const AGENT_TONE: Record<string, string> = {
  at_risk: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  lapsed: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  missing: "bg-muted text-muted-foreground",
};
export function agentDealRows<T extends Pick<DealStatusRow, "counted" | "bucket">>(rows: T[]) {
  return rows.filter((row) => row.counted && !NOT_PLACED.has(row.bucket));
}

const TONE: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  claim: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  pending: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  at_risk: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  lapsed: "bg-red-500/15 text-red-700 dark:text-red-300",
  missing: "bg-red-500/10 text-red-700 dark:text-red-300",
  not_found: "bg-muted text-muted-foreground",
  no_feed: "bg-muted text-muted-foreground",
};

/** Phoenix calendar day (Sam's time-zone rule), as YYYY-MM-DD. */
function phoenixToday(): Date {
  const s = new Date().toLocaleDateString("en-CA", { timeZone: "America/Phoenix" });
  return new Date(`${s}T12:00:00`);
}
const iso = (d: Date) => d.toLocaleDateString("en-CA");
function windowFor(p: PeriodKey): { start: string; end: string } {
  const t = phoenixToday();
  const end = new Date(t); end.setDate(end.getDate() + 1);
  const start = new Date(t);
  if (p === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  if (p === "month") start.setDate(1);
  if (p === "last30") start.setDate(start.getDate() - 29);
  return { start: iso(start), end: iso(end) };
}
const usd = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }));
const carrierFeedDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Phoenix" });
const day = (s: string) => new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// Only an explicit shared Galaxy application id joins two producer credits.
// Similar-looking posts are review candidates and keep their independent AP.
export function statusPolicies(rows: DealStatusRow[]) {
  const writers = new Map(rows.filter(row => !row.key.startsWith("shared-deal:")).map(row => [row.key, row]));
  const assists = new Map<string, DealStatusRow>();
  for (const row of rows) {
    const id = postedDealId(row.key);
    if (row.comp_split && id && row.key.startsWith("shared-deal:") && writers.get(id)?.comp_split) {
      assists.set(id, row);
    }
  }
  return rows.filter(row => !(row.key.startsWith("shared-deal:") && assists.has(row.key.slice("shared-deal:".length))))
    .map(row => ({ ...row, assist: assists.get(row.key) }));
}

export function possibleDoublePosts(rows: DealStatusRow[]) {
  const groups = new Map<string, DealStatusRow[]>();
  for (const row of rows) {
    if (!row.counted || row.comp_split || !row.agent_id || !postedDealId(row.key) || !row.carrier) continue;
    const name = row.client?.trim().toLowerCase().split(/\s+/);
    const carrier = row.carrier.trim().toLowerCase();
    const number = row.policy_number?.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    const keys = [];
    if (number) keys.push(JSON.stringify([carrier, "number", number]));
    if (name && name.length > 1 && row.annual_premium != null && row.annual_premium > 0) {
      keys.push(JSON.stringify([carrier, row.posted_date, "initial", name[0][0], name.at(-1), row.annual_premium]));
      if (row.product?.trim()) keys.push(JSON.stringify([carrier, row.posted_date, "insured", name.join(" "), row.product.trim().toLowerCase()]));
    }
    for (const key of keys) {
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
  }
  const candidates = new Set<string>();
  for (const group of groups.values()) {
    if (new Set(group.map(row => row.agent_id)).size > 1) {
      for (const row of group) candidates.add(row.key);
    }
  }
  return candidates;
}

export function DealCarrierStatusCard() {
  const { effectiveRole } = useRolePreview();
  const agentView = effectiveRole === "agent";
  const [period, setPeriod] = useState<PeriodKey>("month");
  const [filter, setFilter] = useState("all");
  const win = windowFor(period);

  const query = useQuery({
    queryKey: ["dashboard-deal-status", win.start, win.end],
    staleTime: 2 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("dashboard_deal_status" as never, { p_start: win.start, p_end: win.end } as never);
      if (error) throw error;
      return data as unknown as { feeds?: CarrierFeed[]; deals: DealStatusRow[] };
    },
  });

  const filters = agentView ? AGENT_FILTERS : FILTERS;
  const deals = useMemo(() => {
    const all = statusPolicies(query.data?.deals ?? []);
    return agentView ? agentDealRows(all) : all;
  }, [query.data, agentView]);
  const doublePosts = useMemo(() => agentView ? new Set<string>() : possibleDoublePosts(deals), [deals, agentView]);
  const counts = useMemo(() => Object.fromEntries(filters.map((f) => [f.key, deals.filter((d) => f.match(d.bucket)).length])), [deals, filters]);
  const shown = useMemo(() => deals.filter((d) => filter === "review" ? doublePosts.has(d.key) : (filters.find((f) => f.key === filter) ?? filters[0]).match(d.bucket)), [deals, filter, doublePosts, filters]);
  // An agent sees a chip only when it holds at least one deal ("All" always shows).
  const chips = agentView ? filters.filter((f) => f.key === "all" || (query.data && counts[f.key] > 0)) : filters;

  return (
    <section id="deal-carrier-status" className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Deals by carrier and status">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{agentView ? <>Your deals · carrier &amp; status</> : <>Every deal · carrier &amp; status</>}</h2>
          <p className="text-[13px] text-muted-foreground">
            Includes policies reported by carriers and deals posted in Galaxy.
          </p>
        </div>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={period === p.key} onClick={() => setPeriod(p.key)}
              className={cn("h-8 rounded-md px-2.5 text-[13px]", period === p.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {!agentView && !!query.data?.feeds?.length && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Carrier feed freshness">
          {query.data.feeds.map((feed) => (
            <li key={feed.carrier}>
              {feed.carrier} · {feed.last_success ? `Last verified ${carrierFeedDate.format(new Date(feed.last_success))}` : "No verified pull"}
              {feed.latest_failed ? " · newer pull failed" : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Filter deals by status">
        {chips.map((f) => (
          <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)}
            className={cn("h-8 rounded-full border px-3 text-[13px]", filter === f.key ? "border-primary bg-primary text-primary-foreground" : "border-border text-foreground hover:bg-muted")}>
            {f.label} <span className="tabular-nums opacity-70">{query.data ? counts[f.key] : "—"}</span>
          </button>
        ))}
        {doublePosts.size > 0 && <button type="button" role="tab" aria-selected={filter === "review"} onClick={() => setFilter("review")}
          className={cn("h-8 rounded-full border px-3 text-[13px]", filter === "review" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>
          Possible double posts {doublePosts.size}
        </button>}
      </div>

      {filter === "review" && <p className="mt-2 text-sm text-muted-foreground">These posts from different producers have matching policy details. Both remain in production until the records are reconciled.</p>}
      <div className="mt-3">
        {query.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading deals…</p>
        ) : query.isError && agentView ? (
          <p role="status" className="text-sm text-muted-foreground">
            Your deal statuses did not load. <button type="button" aria-label="Retry deal statuses" className="font-semibold underline" onClick={() => void query.refetch()}>Retry</button>
          </p>
        ) : query.isError ? (
          <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
            Deal statuses unavailable — unknown, not zero. <button type="button" aria-label="Retry deal statuses" className="font-semibold underline" onClick={() => void query.refetch()}>Retry</button>
          </p>
        ) : shown.length === 0 && agentView ? (
          <p className="text-sm text-muted-foreground">Your deals for this period show up here as you post them.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No deals in this period{filter !== "all" ? " with this status" : ""}.</p>
        ) : (
          <>
          {agentView && filter === "save" && (
            <p className="mb-2 text-sm text-muted-foreground">
              A quick call keeps your client covered and your policy paying. <Link className="font-semibold text-primary underline" to="/dashboard/agent-pipeline">Work my clients</Link>
            </p>
          )}
          <ul className="max-h-[32rem] divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {shown.map((d) => (
              <li key={d.key}>
                <button type="button" disabled={!d.agent_id} onClick={() => d.agent_id && openAgentProfile(d.agent_id)}
                  className="grid w-full grid-cols-[1fr_auto] gap-x-3 px-3 py-2 text-left hover:bg-muted/50 disabled:cursor-default">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {d.agent ?? "Agent"}{d.client ? <span className="font-normal text-muted-foreground"> · {d.client}</span> : null}
                    </span>
                    <span className="block truncate text-[12px] text-muted-foreground">
                      <span className="font-medium text-foreground">{d.carrier ?? "Carrier not set"}</span>
                      {d.underwriter ? ` (${d.underwriter})` : ""}{d.product ? ` · ${d.product}` : ""}{d.policy_number ? ` · ${d.policy_number}` : d.comp_split ? "" : " · no policy #"} · {day(d.posted_date)}
                      {d.comp_split ? ` · Comp split${d.portal_agent ? ` · ${d.portal_agent}’s portal` : ""}` : ""}
                      {d.split_share_pending ? " · share pending" : ""}
                      {doublePosts.has(d.key) ? " · Possible double post" : ""}
                      {d.from_portal ? " · Carrier record" : ""}
                      {!agentView && !d.counted ? " · not counted in production" : ""}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className={cn("inline-block rounded-full px-2 py-0.5 text-[12px] font-medium", (agentView ? AGENT_TONE[d.bucket] ?? TONE[d.bucket] : TONE[d.bucket]) ?? "bg-muted text-muted-foreground")} title={agentView ? undefined : d.status_raw ?? d.close_reason ?? undefined}>
                      {agentView ? AGENT_LABEL[d.bucket] ?? d.label : d.label}
                    </span>
                    {d.recorded_status && <span className="block text-xs text-muted-foreground">
                      Recorded · {statusKeyLabel(d.recorded_status.toLowerCase().replaceAll(" ", "_"))}
                    </span>}
                    <span className={cn("block text-sm font-semibold tabular-nums", d.counted || agentView ? "text-foreground" : "text-muted-foreground line-through")}>{d.assist && d.annual_premium != null ? usd(d.annual_premium + (d.assist.annual_premium ?? 0))
                      : d.split_share_pending && d.annual_premium == null ? "AP pending"
                      : d.from_portal && d.annual_premium == null ? "Premium unavailable" : usd(d.annual_premium)}</span>
                  </span>
                </button>
                {d.assist && <p className="mb-2 px-3 text-xs text-muted-foreground">
                  {d.agent || "Writer"} · {usd(d.annual_premium)} AP · Assist by {d.assist.agent || "agent"} · {d.assist.annual_premium == null ? "AP pending" : usd(d.assist.annual_premium) + " AP"}
                </p>}
                {d.carrier?.trim().toLowerCase() === "ethos" && postedDealId(d.key) && (
                  <Link className="mb-2 inline-block px-3 text-xs font-semibold underline" to={`/dashboard/production?deal=${encodeURIComponent(d.key)}`}>
                    View policy review
                  </Link>
                )}
              </li>
            ))}
          </ul>
          </>
        )}
      </div>
    </section>
  );
}
