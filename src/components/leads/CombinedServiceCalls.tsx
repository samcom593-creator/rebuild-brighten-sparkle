import { PolicyOrder, comparePolicies, type Order } from "./PolicyOrder";
import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { contactLinkProps, formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { LeadPagination, LeadSearchField } from "./LeadWorklistControls";
import { matchesLeadQuery } from "@/lib/leadWorklist";

const PAGE_SIZE = 25;
const FILTERS = [
  ["", "All policies"],
  ["Lapse pending", "Lapse pending"],
  ["Lapsed", "Lapsed"],
  ["Active", "Active"],
];

const SOURCE_LABELS = {
  carrier: "Combined carrier record",
  galaxy: "Galaxy record",
};

const EVIDENCE_FIELDS = [
  "Beneficiary (Galaxy)",
  "Scheduled draft day (Galaxy)",
  "Confirmed draft method",
  "Bank account (Galaxy)",
  "Social Security (Galaxy)",
];

function displayStatus(status: string) {
  if (status === "In-Force") return "Active";
  if (status === "Lapse-Pending") return "Lapse pending";
  return status;
}

const premiumCurrency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function formatPremium(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw || !/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) return "Unavailable";
  const amount = Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(amount) ? premiumCurrency.format(amount) : "Unavailable";
}

function statusTone(status: string) {
  switch (displayStatus(status)) {
    case "Active": return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "Lapse pending": return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "Lapsed": return "border-destructive/30 bg-destructive/10 text-destructive";
    default: return "border-border bg-muted text-muted-foreground";
  }
}

type CallRow = {
  key: string;
  name: string;
  status: string;
  source: keyof typeof SOURCE_LABELS;
  product: string | null;
  phone: string | null;
  doNotCall: boolean;
  canViewDetails: boolean;
  address?: string | null;
  addressSource?: string | null;
  locality?: string | null;
  email?: string | null;
  monthlyPremium?: string | null;
  annualPremium?: string | null;
  asOf: string;
  effectiveDate: string | null;
  terminationDate: string | null;
  lastDraft: string | null;
  paidThrough: string | null;
};

type Revealed = { onFile: boolean; ssn?: string | null; routing?: string | null; account?: string | null; bankName?: string | null; accountType?: string | null };

const formatSsn = (value: string) => value.replace(/^(\d{3})(\d{2})(\d{4})$/, "$1-$2-$3");
const HIDE_AFTER_MS = 2 * 60 * 1000;

/** Sam 12-23: type a client's Social Security and bank in, and pull the full numbers back up. Owner only, encrypted, logged. */
function ClientIdentityPanel({ policyNumber, onSaved }: { policyNumber: string; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [form, setForm] = useState({ ssn: "", routing: "", account: "", bankName: "", accountType: "" });

  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(null), HIDE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  const reveal = async () => {
    setRevealing(true);
    const { data, error } = await supabase.rpc("combined_client_identity_reveal", { p_policy_number: policyNumber });
    setRevealing(false);
    if (error) { toast.error(error.message); return; }
    setRevealed((data ?? { onFile: false }) as Revealed);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const args: { p_policy_number: string; p_ssn?: string; p_routing?: string; p_account?: string; p_bank_name?: string; p_account_type?: string } = { p_policy_number: policyNumber };
    if (form.ssn.trim()) args.p_ssn = form.ssn;
    if (form.routing.trim()) args.p_routing = form.routing;
    if (form.account.trim()) args.p_account = form.account;
    if (form.bankName.trim()) args.p_bank_name = form.bankName;
    if (form.accountType) args.p_account_type = form.accountType;
    if (Object.keys(args).length === 1) { toast.error("Type at least one number to save."); return; }
    setSaving(true);
    const { error } = await supabase.rpc("combined_client_identity_save", args);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Saved. Only you can see it.");
    setForm({ ssn: "", routing: "", account: "", bankName: "", accountType: "" });
    setEditing(false);
    setRevealed(null);
    onSaved();
  };

  const field = (key: keyof typeof form, label: string, extra: Record<string, unknown> = {}) => (
    <label className="grid gap-1 text-sm">
      {label}
      <Input value={form[key]} autoComplete="off" spellCheck={false} inputMode="numeric"
        onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))} {...extra} />
    </label>
  );

  return (
    <section aria-label="Social Security and bank" className="space-y-3 rounded-md border bg-background/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Social Security and bank</h3>
        <div className="flex flex-wrap gap-2">
          {revealed ? <Button type="button" variant="outline" onClick={() => setRevealed(null)}>Hide numbers</Button>
            : <Button type="button" variant="outline" disabled={revealing} onClick={() => void reveal()}>{revealing ? "Pulling up…" : "Show full numbers"}</Button>}
          <Button type="button" variant={editing ? "ghost" : "default"} onClick={() => setEditing(current => !current)}>
            {editing ? "Cancel" : "Add or change"}
          </Button>
        </div>
      </div>
      {revealed && (revealed.onFile ? (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div><dt className="text-muted-foreground">Social Security</dt><dd className="font-mono text-base">{revealed.ssn ? formatSsn(revealed.ssn) : "Not on file"}</dd></div>
          <div><dt className="text-muted-foreground">Routing number</dt><dd className="font-mono text-base">{revealed.routing ?? "Not on file"}</dd></div>
          <div><dt className="text-muted-foreground">Account number</dt><dd className="font-mono text-base">{revealed.account ?? "Not on file"}</dd></div>
          <div><dt className="text-muted-foreground">Bank</dt><dd>{[revealed.bankName, revealed.accountType].filter(Boolean).join(" · ") || "Not on file"}</dd></div>
          <p className="text-xs text-muted-foreground sm:col-span-3">Hides itself in 2 minutes. Every look is logged.</p>
        </dl>
      ) : <p className="text-muted-foreground">Nothing saved for this client yet. Tap Add or change.</p>)}
      {editing && (
        <form onSubmit={event => void save(event)} className="grid gap-3 sm:grid-cols-2">
          {field("ssn", "Social Security number", { placeholder: "123-45-6789", maxLength: 11 })}
          {field("bankName", "Bank name", { inputMode: "text", placeholder: "Chase", maxLength: 80 })}
          {field("routing", "Routing number", { placeholder: "9 digits", maxLength: 9 })}
          {field("account", "Account number", { placeholder: "4 to 17 digits", maxLength: 17 })}
          <label className="grid gap-1 text-sm">
            Account type
            <select className="h-10 rounded-md border bg-background px-2" value={form.accountType}
              onChange={event => setForm(current => ({ ...current, accountType: event.target.value }))}>
              <option value="">Keep as is</option>
              <option value="Checking">Checking</option>
              <option value="Savings">Savings</option>
            </select>
          </label>
          <p className="self-end text-xs text-muted-foreground">Leave a box empty to keep what is saved.</p>
          <Button type="submit" disabled={saving} className="sm:col-span-2">{saving ? "Saving…" : "Save"}</Button>
        </form>
      )}
    </section>
  );
}

function PolicyDetails({ policyNumber, userId }: { policyNumber: string; userId: string | undefined }) {
  const queryClient = useQueryClient();
  const details = useQuery({
    queryKey: ["combined-service-policy-detail", userId, policyNumber],
    enabled: Boolean(userId),
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("combined_service_policy_detail", { p_policy_number: policyNumber });
      if (error) throw error;
      return data && typeof data === "object" && !Array.isArray(data) ? data : null;
    },
  });
  if (details.isPending) return <p role="status">Loading policy details…</p>;
  if (details.isError) return <Button variant="outline" onClick={() => void details.refetch()}>Retry policy details</Button>;
  if (!details.data) return <p>Policy details unavailable.</p>;
  const { "Recording call ID": recordingId, "Client recording call ID": clientRecordingId, ...fields } = details.data;
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {EVIDENCE_FIELDS.map(label => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{String(fields[label] ?? "Unavailable")}</dd>
          </div>
        ))}
        <div>
          <dt className="text-muted-foreground">Sale transcript</dt>
          <dd>{typeof recordingId === "string" ? (
            <Link className="underline" to={`/dashboard/recordings?view=team&call=${encodeURIComponent(recordingId)}`}>Open recording and transcript</Link>
          ) : "No verified match"}</dd>
        </div>
        {typeof clientRecordingId === "string" && clientRecordingId !== recordingId && (
          <div>
            <dt className="text-muted-foreground">Client call (name and phone match)</dt>
            <dd><Link className="underline" to={`/dashboard/recordings?view=team&call=${encodeURIComponent(clientRecordingId)}`}>Open client call transcript</Link></dd>
          </div>
        )}
      </dl>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {Object.entries(fields).filter(([label]) => !EVIDENCE_FIELDS.includes(label)).map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
      </dl>
      <ClientIdentityPanel policyNumber={policyNumber}
        onSaved={() => void queryClient.invalidateQueries({ queryKey: ["combined-service-policy-detail", userId, policyNumber] })} />
    </div>
  );
}

export function CombinedServiceCalls() {
  const { user } = useAuth();
  const [status, setStatus] = useState("");
  const [order, setOrder] = useState<Order>("");
  const [source, setSource] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [openPolicy, setOpenPolicy] = useState<string | null>(null);
  const [openedCallLinks, setOpenedCallLinks] = useState<Set<string>>(() => new Set());
  const list = useQuery({
    queryKey: ["combined-service-call-list", user?.id],
    enabled: Boolean(user),
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("combined_service_call_list");
      if (error) throw error;
      return Array.isArray(data) ? data as CallRow[] : [];
    },
  });
  const rows = list.data ?? [];
  const sourceRows = rows.filter(row => !source || row.source === source);
  const matches = sourceRows.filter(row =>
    (!status || displayStatus(row.status) === status) &&
    matchesLeadQuery(search, [row.name, row.key, row.product, ...(row.canViewDetails ? [row.address, row.locality, row.email] : [])], [row.phone]),
  ).sort((a,b) => order === "premium" ? comparePolicies(order,a.monthlyPremium,b.monthlyPremium) : comparePolicies(order,a.effectiveDate,b.effectiveDate));
  const statusCounts = new Map<string, number>();
  for (const row of sourceRows) {
    const label = displayStatus(row.status);
    statusCounts.set(label, (statusCounts.get(label) ?? 0) + 1);
  }
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));
  const hasGalaxyRecords = rows.some(row => row.source === "galaxy");
  const selectStatus = (value: string) => {
    setStatus(value);
    setPage(0);
    setOpenPolicy(null);
  };

  return (
    <section aria-label="Combined policy calls" className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Combined policy calls</h2>
        <span className="inline-flex items-center gap-2 rounded-full border bg-muted/50 px-3 py-1.5 text-xs font-medium" aria-live="polite">
          <Phone className="h-3.5 w-3.5" aria-hidden="true" />
          {openedCallLinks.size} policy call links opened this session
        </span>
      </div>
      <div role="group" aria-label="Filter Combined policy calls" className="flex flex-wrap gap-2">
        {FILTERS.map(([value, label]) => (
          <Button type="button" key={value} variant={status === value ? "default" : "outline"} aria-pressed={status === value}
            onClick={() => selectStatus(value)}>
            {label}{list.data && ` (${value ? statusCounts.get(value) ?? 0 : sourceRows.length})`}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1 text-sm">
          Policy status
          <select className="h-10 rounded-md border bg-background px-2" value={status} onChange={event => selectStatus(event.target.value)}>
            <option value="">Any status</option>
            {[...new Set([status, ...statusCounts.keys()])].filter(Boolean).sort().map(label => (
              <option key={label} value={label}>{label} ({statusCounts.get(label) ?? 0})</option>
            ))}
          </select>
        </label>
        <PolicyOrder order={order} change={v => {setOrder(v); setPage(0);}} />
        {hasGalaxyRecords && (
          <label className="grid gap-1 text-sm">
            Record source
            <select className="h-10 rounded-md border bg-background px-2" value={source} onChange={event => {
              setSource(event.target.value);
              selectStatus("");
            }}>
              <option value="">Both sources</option>
              <option value="carrier">Combined carrier records</option>
              <option value="galaxy">Galaxy records</option>
            </select>
          </label>
        )}
      </div>
      <LeadSearchField label="Search Combined calls" placeholder="Client, phone, policy, product, address or email" value={search} onChange={value => { setSearch(value); setPage(0); setOpenPolicy(null); }} />
      {list.isError ? <Button variant="outline" onClick={() => void list.refetch()}>Retry Combined calls</Button>
        : list.isPending ? <p role="status">Loading Combined calls…</p>
        : !matches.length ? <p>No policies match these filters.</p>
        : (
          <ul className="space-y-2">
            {matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(row => {
              const href = row.phone && !row.doNotCall ? phoneHref(row.phone) : null;
              return (
                <li key={row.key} className="grid gap-3 rounded-lg border bg-background/40 p-3 text-sm sm:grid-cols-[1.5fr_1fr_auto]">
                  <div className="min-w-0 space-y-1">
                    <strong className="text-base">{row.name}</strong>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${statusTone(row.status)}`}>{displayStatus(row.status)}</span>
                      <span className="text-muted-foreground">{row.key}</span>
                    </div>
                    {row.canViewDetails && (
                      <div className="space-y-1 break-words">
                        {row.address ? (
                          <p><span className="font-medium">Address </span>{row.address}
                            {row.addressSource && row.addressSource !== "Policy record" && (
                              <span className="block text-xs text-muted-foreground">Matched from {row.addressSource}</span>
                            )}
                          </p>
                        ) : (
                          <p className="text-muted-foreground">{row.locality ? `${row.locality} · ` : ""}Street address unavailable</p>
                        )}
                        {row.email && <p className="break-all">{row.email}</p>}
                      </div>
                    )}
                    {row.product && <p>{row.product}</p>}
                    <p className="text-muted-foreground">{SOURCE_LABELS[row.source]} · {row.asOf}</p>
                    {row.canViewDetails && (
                      <dl className="grid max-w-sm grid-cols-2 gap-2 pt-2">
                        <div className="rounded-md border bg-muted/30 p-2">
                          <dt className="text-xs text-muted-foreground">Monthly premium</dt>
                          <dd className="text-base font-semibold tabular-nums">{formatPremium(row.monthlyPremium)}</dd>
                        </div>
                        <div className="rounded-md border bg-muted/30 p-2">
                          <dt className="text-xs text-muted-foreground">Annual premium</dt>
                          <dd className="text-base font-semibold tabular-nums">{formatPremium(row.annualPremium)}</dd>
                        </div>
                      </dl>
                    )}
                  </div>
                  <div>
                    <p>Last confirmed draft <span className="font-medium">{row.lastDraft || "Unavailable"}</span></p>
                    <p className="text-muted-foreground">Paid through {row.paidThrough || "unavailable"}</p>
                    <p className="text-muted-foreground">Effective {row.effectiveDate || "unavailable"}</p>
                    {row.terminationDate && <p className="text-muted-foreground">Ended {row.terminationDate}</p>}
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                    {href && row.phone ? <Button asChild>
                      <a href={href} {...contactLinkProps(href)} onClick={() => setOpenedCallLinks(current => new Set(current).add(row.key))}>
                        <Phone className="mr-1 h-4 w-4" aria-hidden="true" /> Call {formatPhoneDisplay(row.phone)}
                      </a>
                    </Button> : <p className="self-center text-muted-foreground">{row.doNotCall ? "Do not call" : "Phone unavailable"}</p>}
                    {row.canViewDetails && (
                      <Button variant="ghost" aria-expanded={openPolicy === row.key}
                        onClick={() => setOpenPolicy(current => current === row.key ? null : row.key)}>
                        {openPolicy === row.key ? "Hide policy details" : "Policy details"}
                      </Button>
                    )}
                  </div>
                  {openPolicy === row.key && row.canViewDetails && (
                    <div className="rounded-md bg-muted/30 p-3 sm:col-span-3">
                      <PolicyDetails policyNumber={row.key} userId={user?.id} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      <LeadPagination page={currentPage} pageSize={PAGE_SIZE} total={matches.length} onPageChange={value => { setPage(value); setOpenPolicy(null); }} label="Combined calls" />
    </section>
  );
}
