import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useIsPhone } from "@/hooks/useIsPhone";
import { monthStartKey, shiftDateKey, shiftMonthKey } from "@/lib/businessClock";
import { CarrierPolicyCohortCard } from "@/components/dashboard/CarrierPolicyCohortCard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import {
  repeatedCoverageKeys, financePolicySummary, financePolicyCoverage, financePaidStatus, parseFinancePolicyBook, POLICY_COVERAGE_LABELS,
  type FinancePolicy, type FinancePolicyBook, type PolicyCoverage,
} from "@/lib/financePolicyBook";

const currency = (value: number | null) => value === null ? "Not reported" : value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const INITIAL_ROWS = 100;
/** A phone shows a short stack of cards first: 100 six-column rows made the page 20,000 px tall. */
const PHONE_ROWS = 10;
const COVERAGE_COLORS: Record<PolicyCoverage, string> = {
  active: "bg-emerald-500", claim: "bg-emerald-300", pending: "bg-cyan-400", at_risk: "bg-amber-400",
  lapsed: "bg-rose-500", not_taken: "bg-orange-400", declined: "bg-red-600", abandoned: "bg-violet-400", unknown: "bg-muted-foreground/50", started: "bg-sky-300", quote: "bg-slate-300",
};

/** "Dec 4", with the year only when it is not this one: a phone row has no room for 2026-12-04 three times. */
function dayText(iso: string | null): string | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const year = iso.slice(0, 4) === String(new Date().getFullYear()) ? undefined : "numeric";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year, timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

/** Whose writing code the carrier filed the policy under, when it is not simply the viewer's own sale. */
function codeNote(policy: FinancePolicy): string | null {
  if (policy.writtenUnder) return `Written under ${policy.writtenUnder}'s code`;
  if (policy.soldBy) return `Sold by ${policy.soldBy}`;
  return null;
}

/** The viewer's own recent posts that no readable carrier list contains. */
function notOnFileLine(gap: FinancePolicyBook["postedNotOnFile"]): string | null {
  if (!gap || gap.count === 0) return null;
  const policies = gap.count === 1 ? "1 policy you posted" : `${gap.count.toLocaleString()} policies you posted`;
  return `${policies} in the last 60 days (${currency(gap.annualPremium)} a year) ${gap.count === 1 ? "is" : "are"} not in the carrier's records yet. Check the policy number on each post.`;
}

/** One carrier fact. On a phone the label and small print sit left with the figure on the right; from a tablet up they stack. */
function CarrierFact({ label, value, tone, notes }: { label: string; value: string; tone?: string; notes: Array<string | null | false> }) {
  return (
    <div data-fact={label} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-lg border border-border bg-muted/20 p-3 sm:block sm:p-4">
      <p className="text-sm font-bold text-muted-foreground">{label}</p>
      <p className={`galaxy-stat row-span-2 text-xl font-black tabular-nums sm:mt-3 sm:break-words sm:text-3xl ${tone ?? ""}`}>{value}</p>
      <div className="min-w-0">
        {notes.filter(Boolean).map(note => <p key={String(note)} className="mt-1 text-xs text-muted-foreground sm:mt-2 sm:text-sm">{note}</p>)}
      </div>
    </div>
  );
}

/** Carrier policy outcomes and recorded chargebacks remain separate from commission cash. */
export function PolicyFinancialEvidence({ book }: { book: FinancePolicyBook }) {
  const paying = financePaidStatus(book.policies);
  const portal = book.ethosPortal;
  const charged = book.chargebacks?.count ?? 0;
  const owed = book.chargebacks?.outstandingDebt ?? 0;
  const policies = (n: number) => `${n.toLocaleString()} ${n === 1 ? "policy" : "policies"}`;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Issue and placement evidence">
      <div>
        <h3 className="galaxy-heading text-xl font-bold">What the carriers show</h3>
        <p className="mt-1 text-sm text-muted-foreground">From the carriers' own records for your policies. Premium is a year of premium, not commission paid to you.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <CarrierFact label="Paying now" tone="text-emerald-700 dark:text-emerald-300"
          value={paying.policies === 0 ? "None yet" : paying.annualPremium === null ? "Incomplete" : currency(paying.annualPremium)}
          notes={[
            paying.policies > 0 && `${policies(paying.policies)}${paying.carriers.length > 0 ? ` · ${paying.carriers.join(", ")}` : ""}`,
            paying.missingPremium > 0 && `Known premium ${currency(paying.knownAnnualPremium)} · ${paying.missingPremium} with no premium on file`,
            paying.otherPolicies > 0 && `${policies(paying.otherPolicies)} not confirmed paying yet`,
          ]} />
        <CarrierFact label="Chargebacks on record" tone={charged > 0 ? "text-rose-700 dark:text-rose-300" : "text-muted-foreground"}
          value={charged > 0 ? currency(book.chargebacks!.amount) : "None"}
          notes={[!book.chargebacks ? "The carriers sent no commission statement." : charged > 0 ? `${charged.toLocaleString()} on carrier statements, all history` : "A lapsed policy shows here once the carrier charges it back."]} />
        <CarrierFact label="Owed back to a carrier" tone={owed ? undefined : "text-muted-foreground"}
          value={owed ? currency(owed) : "None"}
          notes={[owed ? "The carrier's own balance. It can include the chargebacks beside it." : null]} />
      </div>
      {portal && <details className="border-t border-border pt-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-foreground">Ethos portal totals</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div><p className="font-semibold">Ethos issued AP · portal</p><p className="mt-1 text-xl font-bold tabular-nums text-foreground">{currency(portal.issuedAnnualPremium)}</p></div>
          <div><p className="font-semibold">Ethos in-force AP · portal</p><p className="mt-1 text-xl font-bold tabular-nums text-foreground">{currency(portal.inforceIssuedAnnualPremium)}</p></div>
        </div>
        <p className="mt-3">Portal totals belong to the matched carrier NPN and may include its downline. These all-time totals are excluded from your personal policy-row totals; the response supplies no portal snapshot date.</p>
      </details>}
    </section>
  );
}

/** Pure presentation for the authorized carrier response, including synthetic visual QA. */
export function PolicyBookView({ book, onViewPayments }: { book: FinancePolicyBook; onViewPayments?: () => void }) {
  const [search, setSearch] = useState("");
  const [coverage, setCoverage] = useState<"all" | PolicyCoverage>("all");
  const [carrier, setCarrier] = useState("all");
  const [payment, setPayment] = useState("all");
  const [carrierStatus, setCarrierStatus] = useState("all");
  const [visibleCount, setVisibleCount] = useState(INITIAL_ROWS);
  const [review, setReview] = useState("all");
  const [soldFrom, setSoldFrom] = useState("");
  const [soldThrough, setSoldThrough] = useState("");
  const repeated = useMemo(() => repeatedCoverageKeys(book.policies), [book.policies]);
  const summary = useMemo(() => financePolicySummary(book.policies), [book.policies]);
  const coverageMix = useMemo(() => financePolicyCoverage(book.policies), [book.policies]);
  const statusOptions = useMemo(() => Array.from(new Set(book.policies.flatMap(policy => {
    const status = policy.rawStatus ?? policy.preStatus;
    return status ? [status] : [];
  }))).sort(), [book.policies]);
  const carriers = useMemo(() => Array.from(new Set(book.policies.map(policy => policy.carrier))).sort(), [book.policies]);
  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return book.policies.filter(policy => (!soldFrom || (policy.soldOn !== null && policy.soldOn >= soldFrom)) &&
      (!soldThrough || (policy.soldOn !== null && policy.soldOn <= soldThrough)) &&
      (review !== "repeat" || repeated.has(policy.key)) &&
      (review !== "chargeback" || (policy.chargeback !== null && policy.chargeback !== 0)) && (coverage === "all" || policy.coverage === coverage) && (carrier === "all" || policy.carrier === carrier) &&
      (payment === "all" || (payment === "paid" ? policy.payment === "paid" || policy.payment === "premium_paying" : policy.payment === payment)) &&
      (carrierStatus === "all" || (policy.rawStatus ?? policy.preStatus) === carrierStatus) && (!needle ||
      [policy.policyNumber, policy.client, policy.carrier, policy.product, policy.rawStatus, policy.preStatus, policy.statusLabel].some(value => value?.toLocaleLowerCase().includes(needle))));
  }, [book.policies, search, coverage, carrierStatus, carrier, payment, repeated, review, soldFrom, soldThrough]);
  const filteredActive = Boolean(soldFrom || soldThrough || review !== "all" || search || carrier !== "all" || coverage !== "all" || carrierStatus !== "all" || payment !== "all");
  const phone = useIsPhone();
  const [phoneCount, setPhoneCount] = useState(PHONE_ROWS);
  // A new search or filter starts again from the top of the stack.
  useEffect(() => { setPhoneCount(PHONE_ROWS); }, [filtered]);
  const clearFilters = () => { setReview("all"); setSoldFrom(""); setSoldThrough(""); setSearch(""); setCarrier("all"); setCoverage("all"); setCarrierStatus("all"); setPayment("all"); setVisibleCount(INITIAL_ROWS); };
  const metrics = [
    { label: "Policies", value: summary.policies.toLocaleString(), detail: "On file with the carriers", color: "text-cyan-700 dark:text-cyan-300" },
    { label: "In force", value: summary.inForce.toLocaleString(), detail: "Active with the carrier", color: "text-emerald-700 dark:text-emerald-300" },
    // Sam 2026-12-18: the count stays (it is actionable), framed as policies to save, and the tile opens them.
    { label: "Policies to save", value: summary.atRisk.toLocaleString(), detail: summary.atRisk > 0 ? "A payment to fix keeps them paying you. Tap to see them" : "None need a payment fix right now", color: "text-amber-700 dark:text-amber-300",
      onClick: summary.atRisk > 0 ? () => { setCoverage("at_risk"); setVisibleCount(INITIAL_ROWS); } : undefined },
    { label: "Annual premium", value: summary.missingPremium === summary.policies && summary.policies > 0 ? "Unavailable" : currency(summary.annualPremium), detail: summary.missingPremium ? `${summary.missingPremium} with no premium on file, so this is a partial total` : "Across the listed policies", color: "text-emerald-700 dark:text-emerald-300" },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(metric => {
          const body = <>
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground sm:text-sm">{metric.label}</p>
            <p className={`galaxy-stat mt-2 break-words text-2xl font-black italic tabular-nums sm:mt-3 sm:text-4xl ${metric.color}`}>{metric.value}</p>
            <p className="mt-2 text-xs text-muted-foreground sm:mt-3 sm:text-sm">{metric.detail}</p>
          </>;
          return "onClick" in metric && metric.onClick
            ? <button key={metric.label} type="button" onClick={metric.onClick} className="min-w-0 rounded-xl border-2 border-border bg-card p-3 text-left transition-colors hover:border-primary/50 sm:p-5">{body}</button>
            : <div key={metric.label} className="min-w-0 rounded-xl border-2 border-border bg-card p-3 sm:p-5">{body}</div>;
        })}
      </div>
      <PolicyFinancialEvidence book={book} />
      <div className="flex flex-wrap gap-2" aria-label="Carriers represented in your policy book">
        {carriers.map(name => {
          const source = book.carrierSources.find(item => item.carrier === name);
          const count = book.policies.filter(policy => policy.carrier === name).length;
          return <Button key={name} variant={carrier === name ? "default" : "outline"} type="button" aria-pressed={carrier === name} onClick={() => { setCarrier(carrier === name ? "all" : name); setVisibleCount(INITIAL_ROWS); }} className="h-auto min-h-11 flex-wrap gap-x-2 py-2"><span>{name} · {count.toLocaleString()}</span>{source?.lastSeenOn && <span className="text-xs opacity-75">read {dayText(source.lastSeenOn) ?? source.lastSeenOn}</span>}</Button>;
        })}
      </div>
      {book.policies.length > 0 && <section className="rounded-xl border border-border bg-card p-5" aria-label="Carrier coverage distribution">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2"><h3 className="galaxy-heading text-xl font-black italic uppercase">Carrier coverage</h3><p className="text-sm text-muted-foreground">Policy counts · known annual premium</p></div>
        <div role="img" aria-label={`${coverageMix.map(group => `${group.label}: ${group.count}`).join(", ")}. Annual premium: ${coverageMix.map(group => `${group.label}: ${group.missingPremium === group.count ? "unavailable" : currency(group.annualPremium)}${group.missingPremium > 0 && group.missingPremium < group.count ? " partial" : ""}`).join(", ")}.`} className="space-y-4">
          {coverageMix.map(group => <div key={group.key}>
            <div className="mb-2 flex flex-wrap justify-between gap-2 text-sm"><span className="font-semibold">{group.label} <span className="ml-2 tabular-nums">{group.count.toLocaleString()}</span></span><span className="tabular-nums text-muted-foreground">{group.missingPremium === group.count ? "Premium unavailable" : currency(group.annualPremium)}{group.missingPremium > 0 && group.missingPremium < group.count ? " · partial" : ""}</span></div>
            <div className="h-3 overflow-hidden rounded-full bg-muted" aria-hidden><div className={`h-full rounded-full ${COVERAGE_COLORS[group.key]}`} style={{ width: `${group.count / book.policies.length * 100}%` }} /></div>
          </div>)}
        </div>
      </section>}
      {notOnFileLine(book.postedNotOnFile) && <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm font-semibold text-amber-800 dark:text-amber-200">{notOnFileLine(book.postedNotOnFile)}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:p-4">
        <p className="max-w-3xl text-sm text-muted-foreground">Every policy the carriers have for you is listed below. What each deal pays you is in Commissions.</p>
        {onViewPayments && <Button type="button" variant="outline" onClick={onViewPayments}>View commission payments</Button>}
      </div>
      <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card" aria-label="Carrier policy details">
        <div className="space-y-4 border-b border-border p-4 sm:p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="galaxy-heading text-2xl font-black italic uppercase">Policy details</h3><p className="text-sm text-muted-foreground">{filtered.length.toLocaleString()} of {book.policies.length.toLocaleString()} policies</p></div>
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
            <div className="relative min-w-0"><Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden /><Input value={search} onChange={event => { setSearch(event.target.value); setVisibleCount(INITIAL_ROWS); }} className="h-11 pl-9 text-base" aria-label="Search your policies" placeholder="Policy, product, client or carrier" /></div>
            <select aria-label="Policy carrier" value={carrier} onChange={event => { setCarrier(event.target.value); setVisibleCount(INITIAL_ROWS); }} className="min-h-11 min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground"><option value="all">All carriers</option>{carriers.map(name => <option key={name} value={name}>{name}</option>)}</select>
            <select aria-label="Coverage" value={coverage} onChange={event => { setCoverage(event.target.value as "all" | PolicyCoverage); setVisibleCount(INITIAL_ROWS); }} className="min-h-11 min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground"><option value="all">All coverage</option>{Object.entries(POLICY_COVERAGE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <details className="min-w-0 text-sm"><summary className="cursor-pointer py-2 font-semibold">More filters</summary><div className="mt-2 flex flex-wrap gap-3">
              <label>Review reason<select className="block rounded-md border bg-background p-2" value={review} onChange={e => { setReview(e.target.value); setVisibleCount(INITIAL_ROWS); }}><option value="all">All policies</option><option value="repeat">Same name and carrier ({repeated.size} records)</option><option value="chargeback">Recorded chargeback</option></select></label>
              <label>Sold from<Input type="date" value={soldFrom} max={soldThrough || undefined} onChange={e => { setSoldFrom(e.target.value); setVisibleCount(INITIAL_ROWS); }} /></label>
              <label>Sold through<Input type="date" value={soldThrough} min={soldFrom || undefined} onChange={e => { setSoldThrough(e.target.value); setVisibleCount(INITIAL_ROWS); }} /></label>
              <select aria-label="Carrier issue status" value={carrierStatus} onChange={event => { setCarrierStatus(event.target.value); setVisibleCount(INITIAL_ROWS); }} className="min-h-11 max-w-full rounded-md border border-input bg-background px-3 text-base text-foreground"><option value="all">All carrier statuses</option>{statusOptions.map(status => <option key={status} value={status}>{status}</option>)}</select>
              <select aria-label="Carrier payment state" value={payment} onChange={event => { setPayment(event.target.value); setVisibleCount(INITIAL_ROWS); }} className="min-h-11 max-w-full rounded-md border border-input bg-background px-3 text-base text-foreground"><option value="all">All payment states</option><option value="paid">Paid / premium paying</option><option value="awaiting_payment">Awaiting payment</option><option value="processing">Payment processing</option><option value="unknown">Payment unverified</option></select>
            </div></details>
            {filteredActive && <Button variant="ghost" type="button" onClick={clearFilters}>Clear filters</Button>}
          </div>
        </div>
        {phone ? <ul aria-label="Policies" className="divide-y divide-border border-t border-border">
          {filtered.slice(0, phoneCount).map(policy => <li key={policy.key} className="space-y-1.5 p-4 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 break-words text-base font-bold">{policy.client ?? "Client not reported"}</p>
              <p className="shrink-0 font-bold tabular-nums">{currency(policy.annualPremium)}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="text-sm">{POLICY_COVERAGE_LABELS[policy.coverage]}</Badge>
              <span className={`font-semibold ${policy.statusConflict ? "text-amber-700 dark:text-amber-300" : ""}`}>{policy.statusLabel}</span>
            </div>
            <p className="break-words text-muted-foreground">{[policy.carrier, policy.product ?? "Product not reported", policy.policyNumber ?? "No policy number"].join(" · ")}</p>
            <p className="text-muted-foreground">
              {[
                // "Premium paying · carrier status" under a "Premium paying" status says nothing new.
                policy.paymentLabel.toLowerCase().startsWith(policy.statusLabel.toLowerCase()) ? null : policy.paymentLabel,
                `Effective ${dayText(policy.effectiveOn) ?? "not reported"}`, policy.soldOn ? `Sold ${dayText(policy.soldOn)}` : null,
              ].filter(Boolean).join(" · ")}
            </p>
            {policy.closeReason && <p className="text-muted-foreground">{policy.closeReason}</p>}
            {policy.chargeback !== null && <p className="font-semibold tabular-nums">Recorded chargeback: {currency(policy.chargeback)}</p>}
            {codeNote(policy) && <p className="text-xs text-muted-foreground">{codeNote(policy)}</p>}
            {repeated.has(policy.key) && <p className="font-semibold">Review same-name coverage with this carrier</p>}
          </li>)}
        </ul> : <div className="overflow-x-auto">
          <table className="w-full min-w-[950px] text-sm">
            <caption className="sr-only">Carrier policy product, policy number, issue status, coverage, annual premium, effective date and recorded chargeback. No commission-payment inference.</caption>
            <thead className="bg-muted/40"><tr>{["Policy / product", "Carrier", "Status / payment", "Annual premium", "Effective date", "Recorded chargeback"].map(label => <th key={label} scope="col" className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wide text-muted-foreground">{label}</th>)}</tr></thead>
            <tbody>{filtered.slice(0, visibleCount).map(policy => <tr key={policy.key} className="border-t border-border align-top">
              <td className="max-w-64 px-4 py-4"><p className="break-words text-base font-bold">{policy.product ?? "Product not reported"}</p><p className="mt-1 break-words font-semibold">{policy.policyNumber ?? "Policy number not reported"}</p><p className="mt-1 break-words text-muted-foreground">{policy.client ?? "Client not reported"}</p>{codeNote(policy) && <p className="mt-1 text-sm text-muted-foreground">{codeNote(policy)}</p>}{repeated.has(policy.key) && <p className="mt-1 text-sm font-semibold">Review same-name coverage with this carrier</p>}</td>
              <td className="px-4 py-4"><p className="font-semibold">{policy.carrier}</p>{policy.underwriter && <p className="mt-1 text-muted-foreground">{policy.underwriter}</p>}</td>
              <td className="max-w-64 px-4 py-4"><p className={`font-semibold ${policy.statusConflict ? "text-amber-700 dark:text-amber-300" : ""}`}>{policy.statusLabel}</p><Badge variant="outline" className="mt-2 text-sm">{POLICY_COVERAGE_LABELS[policy.coverage]}</Badge><p className="mt-2 text-sm text-muted-foreground">{policy.paymentLabel}</p><p className="mt-2 text-xs text-muted-foreground">Carrier: <span>{policy.rawStatus ?? policy.preStatus ?? "Not reported"}</span></p>{policy.closeReason && <p className="mt-2 text-muted-foreground">{policy.closeReason}</p>}{policy.changedOn && <p className="mt-2 text-muted-foreground">Changed {policy.changedOn}</p>}</td>
              <td className="px-4 py-4"><p className="font-bold tabular-nums">{currency(policy.annualPremium)}</p><p className="mt-2 text-muted-foreground">Face amount: {currency(policy.faceAmount)}</p></td>
              <td className="px-4 py-4"><p className="font-semibold tabular-nums">{policy.effectiveOn ?? "Not reported"}</p>{policy.soldOn && <p className="mt-2 text-muted-foreground">Sold {policy.soldOn}</p>}</td>
              <td className="px-4 py-4 font-semibold tabular-nums">{policy.chargeback === null ? "Not recorded" : currency(policy.chargeback)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {filtered.length === 0 && <div className="space-y-3 p-6 text-base text-muted-foreground"><p>No policies match these filters.</p>{filteredActive && <Button type="button" variant="outline" onClick={clearFilters}>Show all policies</Button>}</div>}
        {phone
          ? filtered.length > phoneCount && <div className="border-t border-border p-4"><Button variant="outline" type="button" className="w-full" onClick={() => setPhoneCount(value => value + PHONE_ROWS)}>Show {Math.min(PHONE_ROWS, filtered.length - phoneCount)} more of {filtered.length} policies</Button></div>
          : filtered.length > visibleCount && <div className="border-t border-border p-4"><Button variant="outline" type="button" onClick={() => setVisibleCount(value => value + 100)}>Show 100 more policies</Button></div>}
      </section>
      <details className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground"><summary className="cursor-pointer text-base font-bold text-foreground">Source coverage and definitions</summary><p className="mt-3">Carriers returned for your linked agent record: {carriers.length ? carriers.join(", ") : "none"}. Missing carriers have no records in this response. A lapse is a coverage status; only a separately recorded amount appears as a chargeback. Effective date is not an issue date or payment date. The source has no commission-payment receipts or issue dates. An issued or in-force policy does not confirm commission payment.</p></details>
    </div>
  );
}

export function PersonalPolicyBook({ onViewPayments }: { onViewPayments?: () => void } = {}) {
  const { user, isLoading: authLoading } = useAuth();
  const today = useBusinessToday();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const cohortStart = selectedMonth ? `${selectedMonth}-01` : monthStartKey(today);
  const cohortEnd = [shiftMonthKey(cohortStart, 1), shiftDateKey(today, 1)].sort()[0];
  const me = useAgentIdentity();
  const belongsToViewer = Boolean(user && me.userId === user.id);
  const agentId = belongsToViewer && !authLoading && me.identity?.status === "resolved" ? me.agentId : null;
  const query = useQuery({
    queryKey: ["finance-policy-book", user?.id ?? null, agentId],
    enabled: Boolean(agentId),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("agent_carrier_book" as never, { p_agent_id: agentId } as never);
      if (error) throw error;
      return parseFinancePolicyBook(data, agentId!);
    },
  });
  if (authLoading || me.isLoading || !belongsToViewer) return <QueryState status="loading" label="your agent record" />;
  if (me.identity?.status === "error" || me.isError) return <QueryState status="error" label="your agent record" error={me.identity?.status === "error" ? me.identity.message : "Your agent record could not load."} onRetry={me.refetch} />;
  if (me.identity?.status === "ambiguous") return <QueryState status="empty" title="More than one agent record matches this login" body="Ask an admin to merge the records before viewing your policies." />;
  if (!agentId) return <QueryState status="empty" title="This login has no agent record" body="Ask an admin to link it." />;
  return (
    <section className="space-y-4" aria-label="Your policy book">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-2xl font-bold">Your policy book</h2><p className="mt-1 text-sm text-muted-foreground">Every policy the carriers have for you, and where each one stands.</p></div>
        <Button type="button" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw className="h-4 w-4" aria-hidden /> Refresh policies</Button>
      </div>
      <div className="flex flex-wrap items-center gap-3"><label htmlFor="finance-cohort-month" className="text-sm font-semibold">Posted in</label><Input id="finance-cohort-month" type="month" className="h-10 w-auto" value={selectedMonth ?? today.slice(0, 7)} max={today.slice(0, 7)} onChange={event => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value) && event.target.value <= today.slice(0, 7)) setSelectedMonth(event.target.value); }} /></div>
      <CarrierPolicyCohortCard key={`${user!.id}:${agentId}`} agentId={agentId} start={cohortStart} endExclusive={cohortEnd} />
      <QueryState {...describeQuery({ ...query, isEmpty: query.data?.policies.length === 0 && !query.data?.ethosPortal && !query.data?.chargebacks?.count && !query.data?.chargebacks?.outstandingDebt })} label="your policy book" onRetry={() => void query.refetch()} asOf={query.dataUpdatedAt} title="No carrier policies on file" body={notOnFileLine(query.data?.postedNotOnFile ?? null) ?? "No carrier policy records were returned for your linked agent record."}>
        {query.data && <PolicyBookView key={`${user!.id}:${agentId}`} book={query.data} onViewPayments={onViewPayments} />}
      </QueryState>
    </section>
  );
}
