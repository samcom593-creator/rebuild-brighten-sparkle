import { CallNotes } from "@/components/leads/CallNotes";
import { useCallNotes, useCallSync } from "@/hooks/useCallNotes";
import { businessDateKey } from "@/lib/businessClock";
import { callBookmark, callingOrder, withinHours } from "@/lib/callingOrder";
import { celebrate, prefersReducedMotion } from "@/lib/celebrate";
import { CallRun, CallContext } from "@/components/leads/CallRun";
import { SubmitDealDialog } from "@/components/deals/SubmitDealDialog";
import { capturedDeal, type DealSeed } from "@/lib/capturedDeal";
import type { Capture } from "@/lib/leadCapture";
import { callStage, stages, stageKeys, type CallStage } from "@/lib/callStages";
import { LeadCapture } from "@/components/leads/LeadCapture";
import { captureQueue, resultField, stageField, type CallResult } from "@/lib/leadCapture";
import { clientCallTime, clientCallTimeText } from "@/lib/clientCallTime";
import { PolicyOrder, comparePolicies, type Order } from "@/components/leads/PolicyOrder";
import { ClientAge } from "@/components/ClientAge";
// MyLeads: the leads Sam or Aisha gave you to work (MP-310 wave 3, 2026-10-29).
//
// my_lead_bundles() returns only the caller's live leads in bundles they hold, with the dialer's do-not-call numbers
// already removed. One tap records what happened (lead_bundle_item_set). Do not call takes the Call link away for
// good, and the number never goes into another bundle.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ChevronDown, Inbox, Phone, PhoneCall, Mic, Check, Trophy, UserPlus, X, LockKeyhole, ArrowRight, RefreshCw } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useOptionalAuth } from "@/hooks/useAuth";
import { DIALER_PATH, useDialerEngine } from "@/lib/galaxyDialerEngine";
import { MY_DIALER_LEADS_KEY, loadMyDialerLeads } from "@/lib/galaxyDialerQueries";
import { useAssignedDialQueue, assignedQueueFor } from "@/lib/assignedDialQueue";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PageHeader } from "@/components/ui/page-header";
import { LeadStatePrompt } from "@/components/dashboard/LeadStatePrompt";
import { GlassCard } from "@/components/ui/glass-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { contactLinkProps, formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { LeadResultStrip } from "@/components/leads/LeadResultStrip";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { POS_POLICY_AGE_OPTIONS, LEAD_STATUS_BUTTONS, canDial, isOpenLead, leadStatusLabel } from "@/lib/leadBundles";
import { HIDDEN_DETAIL_KEYS, HIDDEN_SOURCE_KEYS, cleanPackName, leadFactChips, leadHistoryNote, type LeadFactChip } from "@/lib/leadCardFacts";
import { CallScriptSheet } from "@/components/scripts/CallScriptSheet";
import { recordDialTap } from "@/lib/leadDialTap";
import { looseSupabase } from "@/lib/looseSupabase";
import { contactHoldLabel } from "@/lib/leadResultProgress";
import { MY_LEADS_QUERY_KEY, fetchMyLeads, leadHasPhone, assignedPosSource } from "@/lib/myLeads";
import { cn } from "@/lib/utils";
import { CallCenterVoiceRecorder } from "@/components/callcenter/CallCenterVoiceRecorder";
import { QueryState } from "@/components/ui/query-state";
import { LeadFilterSelect, LeadPagination, LeadSearchField } from "@/components/leads/LeadWorklistControls";
import { useLeadPagination } from "@/hooks/useLeadPagination";
import { leadChoices, leadKinds, type LeadView as Show } from "@/lib/leadChoices";
import { helpRequestHref } from "@/lib/helpRequest";
import { compareLeadResponse, leadResponsePriority } from "@/lib/leadResponsePriority";
import { CarrierFilterBar, LeadAvatar, LeadHeadline, LeadRunScoreboard, PackProgress } from "@/components/leads/LeadCardHeadline";
import { carrierTone, leadCarrier, policyStanding } from "@/lib/leadCarrier";
import { LeadContactFix, type ContactFixResult } from "@/components/leads/LeadContactFix";
import { ResultHotkeys } from "@/components/leads/ResultHotkeys";
import "@/styles/lead-phone-reveal.css";

interface MyLead {
  item_id: string;
  bundle_id: string;
  bundle_name: string;
  bundle_note: string | null;
  format: string;
  phone10: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  state: string | null;
  age: number | null;
  quality_tier: string | null;
  quality_reason: string | null;
  attrs: Record<string, unknown> | null;
  attempts: number | null;
  last_dialed_at: string | null;
  last_disposition: string | null;
  status: string;
  status_note: string | null;
  status_at: string | null;
  granted_at: string | null;
  /** MP-LEAD-CALLING-HOURS: server verdict — 8 AM to 9 PM (stricter where state law says) in the LEAD's time zone. */
  callable_now?: boolean | null;
  /** Next opening when closed (an instant; shown in the agent's own clock). */
  callable_at?: string | null;
}
// A lead is workable unless the server says its calling hours are closed. An older server
// that does not send the flag leaves every lead workable, exactly as before.
// The server refuses a new number while the last one opened has no result, and names that lead in `hint`.
function resultOwedHint(error: unknown): string | null {
  const e = error as { code?: string; hint?: string; message?: string } | null;
  return e?.code === "P0001" && !!e.hint && !!e.message?.startsWith("Log a result for ") ? e.hint : null;
}

// New numbers stop while the owner reviews an agent's calls (galaxy_operations.limit_new_reveal). Numbers that agent
// already opened keep working, so this is neither a glitch to retry nor a lead that was taken away.
const isNewNumbersPaused = (error: unknown): boolean =>
  !!(error as { message?: string } | null)?.message?.startsWith("New leads are paused for review");

// The contact-hold words live with the result count (src/lib/leadResultProgress.ts), so the list and the strip over
// it can never disagree about which leads are held.
const heldReason = (r: Pick<MyLead, "attrs" | "status">): string =>
  r.status === "do_not_call" ? "Do not call" : contactHoldLabel(r.attrs);
const callableNow = (r: Pick<MyLead, "callable_now" | "attrs" | "status">) => r.callable_now !== false && !heldReason(r);
function opensLabel(iso: string | null | undefined): string {
  if (!iso) return "tomorrow morning";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "tomorrow morning";
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  const day = (date:Date) => businessDateKey(date.getTime());
  const tomorrow = new Date(today.getTime()+86400000);
  if (day(d) === day(today)) return `today at ${time}`;
  if (day(d) === day(tomorrow)) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString("en-US", { weekday: "long" })} at ${time}`;
}
function earliestOpening(list: Array<Pick<MyLead, "callable_at">>): string | null {
  let best: string | null = null;
  for (const r of list) if (r.callable_at && (!best || r.callable_at < best)) best = r.callable_at;
  return best;
}

const SHOW: ReadonlyArray<{ key: Show; label: string }> = [
  { key: "open", label: "To call" },
  { key: "due", label: "Callbacks due" },
  { key: "scheduled", label: "Scheduled" },
  { key: "bad", label: "Bad numbers" },
  { key: "done", label: "Done" },
  { key: "held", label: "Held" },
  { key: "all", label: "All" },
];
// Work mode keys 1-6 log these results in order. Do not call is never a key: one stray press would put the
// number on the Do Not Call list for good.
const HOTKEY_RESULTS = LEAD_STATUS_BUTTONS.filter((b) => b.key !== "do_not_call");
// A lead whose number did not work and that nothing else holds (Sam, 2026-12-29): the agent can find the real
// number and put it back on their To call list. Do Not Call, current clients and import reviews stay held.
const needsNewNumber = (r: Pick<MyLead, "attrs" | "status">): boolean =>
  r.status !== "do_not_call" && (r.status === "bad_number" || r.attrs?.invalid_number === true)
  && !contactHoldLabel({ ...(r.attrs ?? {}), invalid_number: false });
// Due work, unscheduled follow-ups, oldest first-outcome leads, then retries.
// A future callback is planned work, not an overdue response.

// What the agent sees about a lead (Sam, 2026-12-18): the client, the kind of client and what happened before.
// Never a letter grade, a pool or list name, or how old the lead is. See src/lib/leadCardFacts.ts.
const CHIP_TONE: Record<LeadFactChip["tone"], string> = {
  type: "bg-primary/10 border-primary/40 text-primary",
  fact: "bg-muted/40 border-border text-foreground",
  warn: "bg-rose-500/15 border-rose-500/40 text-rose-700 dark:text-rose-300",
};
type CardLead = Pick<MyLead, "attrs" | "quality_reason" | "bundle_name" | "quality_tier" | "format" | "last_disposition" | "last_dialed_at">;
function leadCardChips(l: CardLead): Array<{ key: string; label: string; cls: string }> {
  const chips = leadFactChips(l).map((c) => ({ key: c.key, label: c.label, cls: CHIP_TONE[c.tone] }));
  if (l.attrs?.chargeback === true) chips.unshift({key:"chargeback",label:"Chargeback",cls:CHIP_TONE.warn});
  const premium = l.attrs?.policy_monthly_premium;
  const annual = l.attrs?.policy_annual_premium;
  if (typeof premium === "number" && premium > 0) chips.push({key:"monthly",label:"$"+premium.toFixed(2)+" monthly",cls:CHIP_TONE.fact});
  else if (typeof annual === "number" && annual > 0) chips.push({key:"annual",label:"$"+annual.toFixed(2)+" yearly",cls:CHIP_TONE.fact});
  if (typeof l.attrs?.policy_date === "string") chips.push({key:"policy-date",label:"Policy "+prettyVal("policy_date",l.attrs.policy_date),cls:CHIP_TONE.fact});
  const posSource = assignedPosSource(l);
  if (posSource) {
    // The policy they already own is client information; the pack it came from is not.
    const carrier = ["Reported sale", "POS campaign", "POS pack", "Policy info on file"].includes(posSource) ? null : posSource;
    const age = POS_POLICY_AGE_OPTIONS.find((option) => option.value === (l.attrs?.pos_policy_age ?? "unknown"));
    // One policy-start chip for a policyholder: the generic "Policy <date>" chip above would repeat it.
    const generic = chips.findIndex((c) => c.key === "policy-date");
    if (generic >= 0) chips.splice(generic, 1);
    chips.unshift({ key: "existing-policy", label: carrier ? `Reported policy · ${carrier}` : "Policy ownership reported", cls: CHIP_TONE.type });
    if (age && age.value !== "unknown") chips.splice(1, 0, { key: "policy-age", label: `Policy ${age.label.toLowerCase()}`, cls: CHIP_TONE.fact });
    const usd = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0
      ? value.toLocaleString("en-US", {style: "currency", currency: "USD", maximumFractionDigits: 2}) : null;
    const premium = usd(l.attrs?.policy_monthly_premium);
    const annual = usd(l.attrs?.policy_annual_premium);
    const face = usd(l.attrs?.policy_face_amount);
    chips.splice(1, 0,
      { key: "policy-face", label: face ? `Face amount ${face}` : "Face amount not on file", cls: CHIP_TONE[face ? "fact" : "warn"] },
      { key: "policy-premium", label: premium ? `${premium} monthly` : "Monthly premium not on file", cls: CHIP_TONE[premium ? "fact" : "warn"] },
      ...(annual ? [{ key: "policy-annual", label: `${annual} yearly`, cls: CHIP_TONE.fact }] : []),
      ...(typeof l.attrs?.policy_product === "string" && l.attrs.policy_product.trim() ? [{ key: "policy-product", label: l.attrs.policy_product, cls: CHIP_TONE.fact }] : []),
      ...(typeof l.attrs?.policy_number === "string" && l.attrs.policy_number.trim() ? [{ key: "policy-number", label: `Policy # ${l.attrs.policy_number.trim()}`, cls: CHIP_TONE.fact }] : []),
      ...(typeof l.attrs?.policy_date === "string" ? [{ key: "policy-date", label: `Policy start ${prettyVal("policy_date", l.attrs.policy_date)}`, cls: CHIP_TONE.fact }] : []),
      ...(() => { const s = policyStanding(l.attrs?.policy_standing); return s ? [{ key: "policy-standing", label: `Status ${s.label}`, cls: CHIP_TONE[s.good === false ? "warn" : "fact"] }] : []; })());
  }
  return chips;
}
// The closed card's headline already shows these, so the open card does not say them twice.
const ON_HEADLINE = new Set(["policy-face", "policy-premium", "policy-annual", "policy-standing", "monthly", "annual"]);
function LeadFacts({ lead, skipHeadline = false }: { lead: CardLead; skipHeadline?: boolean }) {
  const chips = leadCardChips(lead).filter((c) => !skipHeadline || !ON_HEADLINE.has(c.key));
  const history = leadHistoryNote(lead.quality_reason);
  const lastCall = lead.last_disposition ? `Last call: ${dispositionLabel(lead.last_disposition)}` : lead.last_dialed_at ? "Called before" : null;
  if (chips.length === 0 && !history && !lastCall) return null;
  return (
    <div className="space-y-1" data-testid="lead-facts">
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chips.slice(0, 8).map((b) => <Badge key={b.key} variant="outline" className={cn("text-[11px] font-normal", b.cls)}>{b.label}</Badge>)}
        </div>
      )}
      {(history || lastCall) && (
        <p className="text-xs text-muted-foreground" data-testid="lead-history">{[history, lastCall].filter(Boolean).join(" ")}</p>
      )}
    </div>
  );
}
const isVeteranLead = (l: CardLead) => leadFactChips(l).some((c) => c.label === "Veteran");

// ---- Full client file (Sam, 2026-11-09: "they need to be able to see all
// client data — it's the whole purpose of said lead"). my_lead_detail joins
// back to the lead's SOURCE record (client_leads / booking packet / lapsed
// deal / dialer history) and the grid renders every non-empty field, so a
// richer source automatically shows more without a UI change.
const DETAIL_LABELS: Record<string, string> = {
  date_of_birth: "Date of birth", ssn_last4: "SSN last 4", alt_phone: "Alt phone", alt_email: "Alt email",
  estimated_ltv: "Est. LTV", last_call_seconds: "Last call (sec)",
};
const prettyKey = (k: string) => DETAIL_LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ");
const MONEY_KEY = /(premium|amount|value|balance|equity|loan)/;
const DATE_KEY = /(date|_at$|dob)/;
function prettyVal(k: string, v: unknown): string {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return MONEY_KEY.test(k) ? `$${v.toLocaleString()}` : String(v);
  if (typeof v === "string") {
    if (DATE_KEY.test(k)) {
      const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T12:00:00" : v);
      if (!Number.isNaN(d.getTime())) return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }
    return v;
  }
  if (Array.isArray(v)) {
    return v
      .map((x) => (x && typeof x === "object" ? Object.values(x as Record<string, unknown>).filter((y) => y != null && y !== "").join(" · ") : String(x)))
      .join(" • ");
  }
  return JSON.stringify(v);
}
const LONG_FIELDS = new Set(["call_summary", "health_notes", "notes", "key_points", "beneficiaries", "missing_fields", "call_notes", "transcript_excerpt"]);

function LeadBaseDetailGrid({ itemId, age }: { itemId: string; age: number | null }) {
  const q = useQuery({
    queryKey: ["my-lead-detail", itemId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_lead_detail" as never, { p_item: itemId } as never);
      if (error) throw new Error(error.message);
      return data as unknown as { source: string; detail: Record<string, unknown> };
    },
    staleTime: 300_000,
  });
  if (q.isLoading) return <div className="grid gap-1.5 sm:grid-cols-2">{[1, 2, 3, 4].map((n) => <Skeleton key={`detail-sk-${n}`} className="h-5 w-full" />)}</div>;
  if (q.isError) return <p className="text-xs text-destructive">Client details did not load. Refresh to try again.</p>;
  const entries = Object.entries(q.data?.detail ?? {}).filter(([k, v]) => k !== "date_of_birth" && k !== "age" && !HIDDEN_DETAIL_KEYS.has(k) && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0));
  const policy = entries.filter(([k])=>k.startsWith("existing_policy_") || ["original_agent","policy_status","policy_number","annual_premium","monthly_premium","carrier","effective_date","face_amount","product"].includes(k));
  return <>
    {policy.length > 0 && <section className="mb-3 rounded-xl border bg-muted/30 p-3">
      <h3 className="mb-2 font-semibold">Policyholder details</h3>
      <dl className="grid grid-cols-2 gap-3 text-sm">{policy.map(([k,v]) => <div key={k}>
        <dt className="text-xs text-muted-foreground">{prettyKey(k.replace(/^existing_policy_/,"policy_"))}</dt>
        <dd className="break-words font-medium">{prettyVal(k,v)}</dd>
      </div>)}</dl>
    </section>}
    <ClientAge dob={q.data?.detail?.date_of_birth} age={q.data?.detail?.age ?? age} />
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
      {entries.filter(e=>!policy.includes(e)).map(([k, v]) => (
        <div key={k} className={cn("min-w-0", LONG_FIELDS.has(k) && "sm:col-span-2")}>
          <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{prettyKey(k)}</dt>
          <dd className="break-words">
            {/* the call itself (Sam, 2026-11-09): a recording URL renders as a
                tappable listen link, not a wall of URL text */}
            {k === "call_recording" && typeof v === "string" && v.startsWith("http") ? (
              <a href={v} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                <Mic className="h-3.5 w-3.5" /> Listen to the call
              </a>
            ) : (
              prettyVal(k, v)
            )}
          </dd>
        </div>
      ))}
    </dl>
  </>;
}

// One fetcher and one query key with the Home card (src/lib/myLeads.ts), so the two never disagree.
const fetchMine = () => fetchMyLeads<MyLead>();

export default function MyLeads() {
  usePageTitle("My Leads");
  const userId = useOptionalAuth()?.user?.id;

  const assignedQueue = useAssignedDialQueue(s => assignedQueueFor(s.queue, userId));
  const liveRun = useDialerEngine(s => s.run);
  // A missing native line must not send an agent in circles. The existing phone
  // reveal flow remains available for every eligible assigned lead.
  const seat = useQuery({queryKey:[...MY_DIALER_LEADS_KEY, userId],queryFn:loadMyDialerLeads,enabled:!!userId,staleTime:15_000,refetchInterval:30_000,retry:1});
  const manualOnly = !liveRun && seat.isSuccess && (seat.data?.ok === false ||
    (seat.data?.ok === true && seat.data.fresh && Array.isArray(seat.data.campaigns) && !seat.data.campaigns.some(c => c.on)));
  const qc = useQueryClient();
  const q = useQuery({ queryKey: MY_LEADS_QUERY_KEY, queryFn: fetchMine, staleTime: 30_000, refetchOnWindowFocus: true });
  const [stage,setStage] = useState<CallStage | null>(null);
  const [show, setShow] = useState<Show>("open");
  const captured = useRef<{item:string; data:Capture} | null>(null);
  const [sale,setSale] = useState<DealSeed | null>(null);
  useEffect(() => {
    captured.current = null;
    setPreview(null);
    setRevealed(null);
    setWorkBundle(null);
    setCompleted(new Set());
    setSale(null);
    if (userId) captureQueue(userId);
  }, [userId]);
  const {notes,setNotes,editNote,message} = useCallSync(userId);
  const [preview,setPreview] = useState<typeof captured.current>(null);
  const onDetails = useCallback((data:Capture,item:string)=>{
    captured.current = {item,data};
    setPreview(captured.current);
  },[]);
  const [completed,setCompleted] = useState<Set<string>>(new Set());
  const [batchStart,setBatchStart] = useState(0);
  const [runSold,setRunSold] = useState(0);
  const saleSeed = useRef<DealSeed|null>(null);
  // the one lead whose recorder is open, and per-lead saved recording paths
  const [recordingFor, setRecordingFor] = useState<string | null>(null);
  const [recordings, setRecordings] = useState<Record<string, string>>({});
  // Work mode (Sam, 2026-11-09): one lead at a time, full client file, and the
  // ONLY way to the next lead is marking what happened — there is no skip.
  const resultButtons = useRef<HTMLDivElement>(null);
  const [workBundle, setWorkBundle] = useState<string | null>(null);
  const [workLeadIds, setWorkLeadIds] = useState<Set<string>>(new Set());
  // list rows whose full client file is expanded
  const [detailOpen, setDetailOpen] = useState<Set<string>>(new Set());
  // The one lead whose result buttons are showing. null = the first lead in view (so the page opens ready to
  // work), "" = the agent closed it. Every other lead is a single line until it is opened or its number is tapped.
  const [activeId, setActiveId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ item: string; phone: string; grantAt: string | null } | null>(null);
  // The lead the server is waiting on before it opens another number. 2026-12-25: in 7 days agents
  // tapped a blocked "Retry number reveal" 200+ times (one agent 43 times in 8 minutes) because the
  // way forward was a 12px link under the button. The page now goes to that lead by itself.
  const [owedResult, setOwedResult] = useState<{ item: string; name: string } | null>(null);
  // Counts refused taps on a new number while this agent's calls are under review; 0 = not paused as far as we know.
  // 2026-12-29: one agent tapped locked leads 46 times in an hour while 150+ they could still call sat among them.
  const [newPaused, setNewPaused] = useState(0);
  const pausedNotice = useRef<HTMLDivElement | null>(null);
  // Results saved on this page this visit. The strip over the list celebrates a clear only after one of these.
  const [resultSaves, setResultSaves] = useState(0);
  const countResultSave = () => setResultSaves((n) => n + 1);
  const reveal = useMutation({
    mutationKey: ["my-leads", "reveal"],
    meta: { silent: true },
    mutationFn: async (item: Pick<MyLead, "item_id" | "granted_at"> & {startingRun?:boolean}) => {
      const { data, error } = await looseSupabase.rpc<{ phone: string }>("my_lead_reveal_phone", { p_item: item.item_id });
      if (error) throw error;
      if (!data || !phoneHref(data.phone)) throw new Error("Phone unavailable.");
      return { item: item.item_id, phone: data.phone, grantAt: item.granted_at, startingRun:item.startingRun };
    },
    onSuccess: (result) => {
      // Opened from the "tap what happened" box: the box stays and nothing unfolds above it, so the number shows up
      // where the agent just tapped instead of pushing it off screen.
      const fromOwedBox = owedResult?.item === result.item;
      if (!fromOwedBox) setOwedResult(null);
      setRevealed(result);
      if (!fromOwedBox) setDetailOpen(new Set([result.item]));
      if (!workBundle && !result.startingRun) void qc.invalidateQueries({ queryKey: MY_LEADS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ["my-lead-detail", result.item] });
      void qc.invalidateQueries({ queryKey: ["my-lead-source-history", result.item] });
      void qc.invalidateQueries({ queryKey: ["my-lead-call-evidence", result.item] });
    },
    onError: (error) => {
      if (!isNewNumbersPaused(error)) return;
      setNewPaused((n) => n + 1);
      setWorkBundle(null);
      resetFilters();
      setPage(0);
    },
  });
  useEffect(() => {
    if (newPaused) pausedNotice.current?.scrollIntoView?.({ behavior: "instant", block: "center" });
  }, [newPaused]);
  // A number or email saved on the card (LeadContactFix). A new number retires the old reveal; in work mode the new
  // number opens straight away so the agent can call it without another tap.
  const contactSaved = (lead: MyLead, result: ContactFixResult, openNow: boolean) => {
    if (result.phoneChanged) {
      setRevealed((cur) => (cur?.item === lead.item_id ? null : cur));
      if (openNow) reveal.mutate({ item_id: lead.item_id, granted_at: lead.granted_at });
    }
    void qc.invalidateQueries({ queryKey: MY_LEADS_QUERY_KEY });
    void qc.invalidateQueries({ queryKey: ["my-lead-detail", lead.item_id] });
  };
  const [focusLeadId, setFocusLeadId] = useState<string | null>(null);
  const leadElements = useRef(new Map<string, HTMLLIElement>());
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setClock(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange",tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange",tick); };
  }, []);
  const [search, setSearch] = useState("");
  const [schedule, setSchedule] = useState<{ item: string; status: string } | null>(null);
  const [stateFilter, setStateFilter] = useState("");
  const [bundleFilter, setBundleFilter] = useState("");
  // One tap shows one carrier's policyholders: Americo, Mutual of Omaha, Senior Life ... (Sam, 2026-12-29).
  const [carrierFilter, setCarrierFilter] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const [policyOrder,setPolicyOrder] = useState<Order>("");
  const [category,setCategory] = useState("");
  const posOnly = searchParams.get("category") === "pos";
  const [posSourceFilter, setPosSourceFilter] = useState("");
  const [posPolicyAge, setPosPolicyAge] = useState("");
  const [posDepartedOnly, setPosDepartedOnly] = useState(false);
  const setPosOnly = (enabled: boolean) => {
    setSearchParams(params => {
      const next = new URLSearchParams(params);
      if (enabled) next.set("category", "pos");
      else next.delete("category");
      return next;
    }, { replace: true });
    setPosSourceFilter("");
    setPosPolicyAge("");
    setPosDepartedOnly(false);
    setActiveId(null);
  };
  const nextInList = useRef<string | null>(null);
  const openRef = useRef<string | null>(null);
  // MP-LEAD-MANAGER-RM (2026-11-24): a recording is saved against its lead the moment the upload
  // finishes. Before this it rode along with the next result tap, so closing the card, reloading or
  // just not tapping a result threw it away: one recording had ever been kept across 4,641 leads handed out.
  // The AI summary arrives on its own clock; whichever of the two lands second completes the row.
  const recPath = useRef<Record<string, string>>({});
  const recSummary = useRef<Record<string, Record<string, unknown>>>({});
  const applicationLanguage = useRef<Record<string, boolean>>({});
  const saveRecording = async (item: string) => {
    const path = recPath.current[item];
    if (!path) return false;
    try {
      const { data, error } = await supabase.rpc("lead_item_add_recording" as never, {
        p_item: item, p_path: path, p_summary: applicationLanguage.current[item] ? { ...recSummary.current[item], application_language_observed: true } : recSummary.current[item] ?? null,
      } as never);
      if (error || (data as { ok?: boolean } | null)?.ok !== true) throw new Error("No recording receipt");
      return true;
    } catch {
      toast.error("The audio uploaded, but we couldn’t confirm the recording update. Check the lead or contact Support Desk.");
      return false;
    }
  };
  // One tap puts a lead into the agent's own client pipeline with everything on file carried over
  // (my_lead_to_pipeline). A second tap finds the same client instead of making a twin.
  const navigate = useNavigate();
  const [inPipeline, setInPipeline] = useState<Record<string, boolean>>({});
  const toPipeline = useMutation({
    mutationKey: ["my-leads", "toPipeline"],
    meta: { silent: true },
    mutationFn: async (item: string) => {
      const { data, error } = await supabase.rpc("my_lead_to_pipeline" as never, { p_item: item } as never);
      if (error) throw new Error(error.message);
      return data as unknown as { client_id: string; created: boolean };
    },
    onSuccess: (res, item) => {
      setInPipeline((m) => ({ ...m, [item]: true }));
      toast.success(res.created ? "Added to your pipeline." : "Already in your pipeline.", {
        action: { label: "Open pipeline", onClick: () => navigate("/dashboard/clients") },
      });
    },
    onError: () => toast.error("Check your pipeline before adding this lead again."),
  });
  const pipelineButton = (item: string, status: string, held = false) => status === "do_not_call" || held ? null : (
    <Button type="button" size="sm" variant="outline" disabled={toPipeline.isPending || inPipeline[item] || revealed?.item !== item} onClick={() => toPipeline.mutate(item)} data-testid="lead-to-pipeline">
      {inPipeline[item] ? <><Check className="mr-1 h-3.5 w-3.5" />In your pipeline</> : <><UserPlus className="mr-1 h-3.5 w-3.5" />Add to my pipeline</>}
    </Button>
  );
  const recorderProps = (item: string) => ({
    onTranscriptionUpdate: () => { /* the audio and its summary are what is kept */ },
    onRecordingStateChange: (recording: boolean) => {
      if (recording) {
        delete recSummary.current[item];
        delete recPath.current[item];
        delete applicationLanguage.current[item];
      }
    },
    onSummaryComplete: (summary: object) => { recSummary.current[item] = { ...summary }; void saveRecording(item); },
    onAudioSaved: (path: string, transcript = "") => {
      applicationLanguage.current[item] = transcript.trim().split(/\s+/).length >= 60
        && !/\b(if|when|once) your application (has been|was|is) submitted\b/i.test(transcript)
        && /\b(your application (has been|was|is) submitted|we (have |just )?submitted your application|your (new )?policy number is|your coverage (has been|was) approved)\b/i.test(transcript);
      recPath.current[item] = path;
      setRecordings((r) => ({ ...r, [item]: path }));
      void saveRecording(item).then((saved) => {
        if (saved) toast.success("Recording saved to this lead. Now tap what happened.");
      });
    },
  });
  const set = useMutation({
    mutationKey: ["my-leads", "set"],
    networkMode: "always",
    meta: { silent: true },
    mutationFn: async ({ item, status, callbackAt }: { item: string; status: string; callbackAt?: string }) => {
      // lead_bundle_item_log is the superset of item_set: same status + note, plus
      // it stores the voice-note path when the agent recorded the call.
      const args = {
        p_item: item, p_status: status,
        p_note: (notes[item] ?? "").trim() || null,
        p_recording_path: recordings[item] ?? null,
      };
      const lead = q.data?.find(row=>row.item_id === item);
      if (lead && status === "sold") saleSeed.current = capturedDeal(item,captured.current?.item === item ? captured.current.data : {},{
        firstName:lead.first_name ?? "", lastName:lead.last_name ?? "", state:lead.state ?? "",
        phone:revealed?.item === item ? revealed.phone : "", email:lead.email ?? "",
        leadSource:assignedPosSource(lead) ? "POS" : "",
      });
      if (userId && lead?.granted_at && lead.attrs && "dial_taps" in lead.attrs) {
        const result:CallResult = {p_given_at:lead.granted_at,p_previous:lead.status_at,p_status:status,
          p_note:args.p_note,p_recording_path:args.p_recording_path,p_callback_at:callbackAt ?? null};
        return captureQueue(userId).submit(item,resultField,JSON.stringify(result));
      }
      // Older database during rollout. Keep its existing save path.
      const { error } = callbackAt
        ? await supabase.rpc("my_lead_schedule_outcome" as never, { ...args, p_callback_at: callbackAt } as never)
        : await supabase.rpc("lead_bundle_item_log" as never, args as never);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_r, v) => {
      toast.success(v.status === "sold" ? "Sale saved! Review your deal." : `Marked ${leadStatusLabel(v.status).toLowerCase()}.`);
      void qc.invalidateQueries({queryKey:["lead-call-today"]});
      if (workBundle) qc.setQueryData<MyLead[]>(MY_LEADS_QUERY_KEY, list =>
        list?.map(row => row.item_id === v.item ? {...row,status:v.status,
          attrs:{...row.attrs,callback_at:v.callbackAt ?? null}} : row));
      countResultSave();
      if (workBundle) setCompleted(prev=>new Set(prev).add(v.item));
      if (v.status === "sold") {
        if (!prefersReducedMotion()) void celebrate("save");
        setRunSold(prev=>prev+1);
        setSale(saleSeed.current);
      }
      setOwedResult((current) => current?.item === v.item ? null : current);
      setSchedule((current) => current?.item === v.item ? null : current);
      setNotes((n) => ({ ...n, [v.item]: "" }));
      setRecordingFor((cur) => (cur === v.item ? null : cur));
      // A result on the open lead opens the next one down, so a pack is worked without scrolling or hunting.
      if (!workBundle && openRef.current === v.item) {
        setActiveId(nextInList.current ?? "");
        setFocusLeadId(nextInList.current);
      }
      void qc.invalidateQueries({ queryKey: MY_LEADS_QUERY_KEY, refetchType:workBundle ? "none" : "active" });
    },
    onError: () => toast.error("Could not confirm this result. Check the lead before saving again."),
  });
  const rows = useMemo(() => (q.data ?? []).map(row => row.callable_now && row.attrs?.closes_at !== undefined && !withinHours(row,clock)
    ? {...row,callable_now:false} : row), [q.data,clock]);
  // During rollout, the list contract identifies a database with the private fields installed.
  const fastList = rows.some(row=>row.attrs && "dial_taps" in row.attrs);
  const captureReady = rows.some(row => row.attrs && "call_stage" in row.attrs);
  const mySold = rows.filter((r) => r.status === "sold").length;
  // All saved results count, including callbacks and no answers.
  const myWorked = rows.filter((r) => r.status !== "new").length;
  // Sam (2026-12-23): "make sure you can see all of his calls, including his scheduled calls". Leads stay on
  // every list outside calling hours; only the Call button waits until their hours open.
  function logOutcome(item: string, status: string) {
    if (status === "callback" || status === "appointment") {
      setSchedule({ item, status });
      return;
    }
    set.mutate({ item, status });
  }

  const scheduleOutcome = (item: string) => schedule?.item === item && (
    <ScheduleLeadOutcome
      state={rows.find((r) => r.item_id === item)?.state}
      key={`${item}:${schedule.status}`}
      status={schedule.status}
      pending={set.isPending}
      onCancel={() => setSchedule(null)}
      onSave={(callbackAt) => set.mutate({ item, status: schedule.status, callbackAt })}
    />
  );

  const changeStage = useMutation({
    networkMode:"always",
    mutationFn: async ({item, next}: {item:string; next:CallStage}) => {
      if (userId) return captureQueue(userId).submit(item,stageField,next);
      const {data,error} = await looseSupabase.rpc<boolean>("my_lead_stage",{p_item:item,p_stage:next});
      if (error || data !== true) throw new Error("Stage not confirmed");
    },
    onSuccess: () => { void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY}); void qc.invalidateQueries({queryKey:["lead-call-today"]}); },
    onError: () => toast.error("Stage not saved. Check your connection and try again."),
  });

  function capture(lead: MyLead) {
    const unlocked = lead.attrs?.contact_locked === false || (revealed?.item === lead.item_id && revealed.grantAt === lead.granted_at);
    if (!captureReady || !userId || !unlocked || heldReason(lead)) return null;
    return <div className="space-y-2">
      <div role="group" aria-label="Set lead stage" className="grid grid-cols-[1fr_1.2fr_1fr_1.6fr_1.3fr] gap-0.5">
        {stageKeys.slice(0,5).map(next => <Button type="button" key={next} size="sm" className="h-11 whitespace-normal px-0.5 text-xs"
          variant={callStage(lead) === next ? "secondary" : "ghost"} aria-pressed={callStage(lead) === next}
          disabled={changeStage.isPending} onClick={() => changeStage.mutate({item:lead.item_id,next})}>{stages[next]}</Button>)}
      </div>
      <LeadCapture key={userId + lead.item_id + lead.granted_at} item={lead.item_id} actor={userId} onDetails={onDetails} />
    </div>;
  }

  function clientFile(lead: MyLead) {
    if (lead.attrs?.contact_locked === true && !(revealed?.item === lead.item_id && revealed.grantAt === lead.granted_at)) {
      return <p className="text-sm text-muted-foreground">Reveal this number to open the client file and source history.</p>;
    }
    return <section className="space-y-2">
      <p className="font-semibold">Client file · {[lead.first_name,lead.last_name].filter(Boolean).join(" ") || "Name unavailable"}</p>
      {lead.email && <p className="break-words text-sm">{lead.email}</p>}
      <LeadDetailGrid age={lead.age} itemId={lead.item_id} context={lead.attrs} />
    </section>;
  }

  function dialControl(lead: MyLead, workMode = false) {
    if (lead.attrs?.closes_at !== undefined && !withinHours(lead,clock)) return <span>Calling hours closed</span>;
    const phone = revealed?.item === lead.item_id && revealed.grantAt === lead.granted_at ? revealed.phone : null;
    const href = phoneHref(phone);
    if (href && phone) {
      return (
        <Button asChild size={workMode ? "lg" : "sm"} variant={workMode ? "default" : "ghost"} className={cn("lead-phone-reveal", workMode ? "h-12 w-full text-base" : "min-h-11 px-2 text-primary")}>
          <a href={href} {...contactLinkProps(href)}
            onClickCapture={(event) => {
              if (lead.attrs?.closes_at !== undefined && !withinHours(lead, Date.now())) {
                event.preventDefault();
                event.stopPropagation();
                setClock(Date.now());
                void q.refetch();
              }
            }}
            onClick={() => {
              setActiveId(lead.item_id);
              void recordDialTap(lead.item_id).then(() => {
                void qc.invalidateQueries({queryKey:["lead-call-today"]});
                void qc.invalidateQueries({ queryKey: ["my-lead-call-evidence", lead.item_id] });
              });
            }}
            data-testid={workMode ? "work-mode-call-link" : "lead-call-link"}>
            <Phone className="h-4 w-4" />Call {formatPhoneDisplay(phone)}
            {!workMode && <span className="lead-phone-reveal-sticker" aria-hidden="true"><LockKeyhole />Number unlocked</span>}
          </a>
        </Button>
      );
    }
    const unlocking = reveal.isPending && reveal.variables?.item_id === lead.item_id;
    const failure = reveal.isError && reveal.variables?.item_id === lead.item_id ? reveal.error : null;
    const blocked = failure as { code?: string; hint?: string; message?: string } | null;
    const owed = !!failure && !!resultOwedHint(failure);
    const timedOut = failure && ((typeof failure === "object" && "code" in failure && failure.code === "57014")
      || /timeout|timed out/i.test(typeof failure === "string" ? failure : failure.message));
    return (
      <span className={cn("inline-flex flex-col items-start", workMode && "w-full")}>
        <Button type="button" size={workMode ? "lg" : "sm"} variant={workMode ? "default" : "ghost"}
          className={cn("lead-phone-lock", workMode ? "h-12 w-full text-base" : "min-h-11 px-2 text-primary")}
          aria-busy={unlocking}
          disabled={reveal.isPending || (workMode && set.isPending)}
          onClick={() => { setActiveId(lead.item_id); setRevealed(null); reveal.mutate(lead); }}
          data-testid={workMode ? "work-mode-reveal-number" : "lead-reveal-number"}>
          <LockKeyhole className="h-4 w-4" />{unlocking ? "Unlocking number…" : owed ? "Finding your last lead…" : failure ? "Retry number reveal" : "Reveal number to call"}
        </Button>
        {failure && <span role="alert" className="text-sm text-destructive">
          {owed ? (owedMissing && !q.isFetching
              ? "Log a result on your last lead first. Tap Refresh leads if it is not in your list."
              : "Log a result on your last lead first. Opening it now.")
            : blocked?.code === "23514" ? "Calling unavailable. Refresh My Leads to check availability."
            : isNewNumbersPaused(failure) ? "New numbers are paused while Sam reviews your calls."
            : blocked?.code === "42501" ? "Lead access changed. Refresh My Leads."
            : timedOut ? "The number lookup timed out. Tap to retry." : "Could not reveal this number. Retry or contact Support Desk."}
        </span>}
      </span>
    );
  }

  const {choices, visible, dialable, inView, policyCompare, calledFirst} = useMemo(() => {
    const inView = (r: MyLead, s: Show) => s === "all" || (s === "bad" ? needsNewNumber(r) : s === "held" ? !!heldReason(r)
      : s === "due" ? callableNow(r) && leadHasPhone(r) && leadResponsePriority(r, clock).kind === "overdue"
      : s === "scheduled" ? !heldReason(r) && ["scheduled", "overdue", "followup_unplanned"].includes(leadResponsePriority(r, clock).kind)
      : s === "open" ? isOpenLead(r.status) && !heldReason(r) && leadResponsePriority(r, clock).kind !== "scheduled"
      : !isOpenLead(r.status));
    const choices = leadChoices(rows, {
      search, state:stateFilter, pack:bundleFilter, carrier:carrierFilter, kind:posOnly ? "pos" : category,
      source:posSourceFilter, age:posPolicyAge, departed:posDepartedOnly, view:show, stage,
    }, inView);
    const {matched} = choices;

    // Callable leads first, so a lead whose hours are closed never sits above one that can be called now.
    // While new numbers are paused, leads this agent already called come before the locked ones.
    const calledFirst = (a: MyLead, b: MyLead) => newPaused ? Number(a.status === "new") - Number(b.status === "new") : 0;
    const visible = show === "open" || show === "due" || show === "scheduled"
      ? [...matched].sort((a, b) => Number(callableNow(b)) - Number(callableNow(a)) || calledFirst(a, b) || compareLeadResponse(a, b, clock)) : [...matched];
    function policyCompare(a: MyLead,b: MyLead) {
      const field = policyOrder === "premium" ? "policy_monthly_premium" : "policy_date";
      const metric = (row: MyLead) => {
        const raw = row.attrs?.[policyOrder === "premium" ? "sort_policy_monthly" : "sort_policy_date"] ?? row.attrs?.[field];
        return typeof raw === "number" || typeof raw === "string" ? raw : null;
      };
      return comparePolicies(policyOrder,metric(a),metric(b));
    }
    if (policyOrder) visible.sort(policyCompare);
    const dialable = visible.filter(r => inView(r, "open") && callableNow(r) && leadHasPhone(r));
    return {choices, visible, dialable, inView, policyCompare, calledFirst};
  }, [rows, clock, search, stateFilter, bundleFilter, carrierFilter, posOnly, category, posSourceFilter,
    posPolicyAge, posDepartedOnly, show, stage, policyOrder, newPaused]);
  const {states, packs:bundles, sources:posSources} = choices;
  const count = choices.view.get;
  const resume = userId && !workBundle ? callBookmark(userId) : "";
  // While new numbers are paused, a run takes only leads this agent already opened: a locked lead would end the run at once.
  const candidates = useMemo(()=>callingOrder(newPaused ? dialable.filter(r=>r.status !== "new") : dialable,clock,resume),[dialable,clock,resume,newPaused]);
  const startCalls = (more=false, outsideFilters=false) => {
    if (!userId || reveal.isPending || set.isPending) return;
    const pool = outsideFilters ? actionable.filter(r=>!newPaused || r.status !== "new") : candidates;
    const remaining = callingOrder(more ? pool.filter(r=>!completed.has(r.item_id) && !workLeadIds.has(r.item_id)) : pool,Date.now(),resume);
    const batch = remaining.slice(0,25);
    const first = batch[0];
    if (!first) { void q.refetch(); return; }
    if (outsideFilters) resetFilters();
    if (!more) setCompleted(new Set());
    setBatchStart(more ? completed.size : 0);
    setRunSold(0);
    setWorkLeadIds(new Set(batch.map(row=>row.item_id)));
    setWorkBundle("*");
    setActiveId(first.item_id);
    setRevealed(null);
    reveal.mutate({item_id:first.item_id,granted_at:first.granted_at,startingRun:true});
  };
  const startAssignedQueue = () => {
    if (!userId) return;
    if (manualOnly) {
      if (!dialable.length || !q.isSuccess) return;
      const first = dialable[0];
      setActiveId(first.item_id); setFocusLeadId(first.item_id);
      return;
    }
    if (!assignedQueue?.items.length) {
      if (!dialable.length || !q.isSuccess) return;
      useAssignedDialQueue.getState().load(userId, dialable.map(r => ({
        item_id: r.item_id, label: [r.first_name, r.last_name].filter(Boolean).join(" ") || "Assigned lead",
      })));
    }
    navigate(DIALER_PATH);
  };
  const pagination = useLeadPagination(visible, JSON.stringify([stage,policyOrder,category,show, search, stateFilter, bundleFilter, carrierFilter, posOnly, posSourceFilter, posPolicyAge, posDepartedOnly]));
  const { pageSize, setPage } = pagination;
  const summaries = useCallNotes(userId,workBundle
    ? rows.filter(row=>workLeadIds.has(row.item_id) && !completed.has(row.item_id)).slice(0,25)
    : pagination.items);
  const closeRun = () => {
    setWorkBundle(null);
    setPreview(null);
    void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY});
  };
  const snapshot = (row:MyLead) => <CallNotes lead={row} saved={summaries.data?.[row.item_id]}
    draft={preview?.item===row.item_id && (row.attrs?.contact_locked === false || revealed?.item === row.item_id) ? preview.data : undefined}/>;
  const openId = activeId === "" ? null : pagination.items.some((r) => r.item_id === activeId) ? activeId : pagination.items[0]?.item_id ?? null;
  // Result taps can advance across a page boundary. Search/filter/page changes explicitly reset the active row.
  useEffect(() => {
    if (!activeId) return;
    const index = visible.findIndex((r) => r.item_id === activeId);
    if (index >= 0) setPage(Math.floor(index / pageSize));
  }, [activeId, visible, pageSize, setPage]);
  useEffect(() => {
    if (!focusLeadId || q.isFetching) return;
    const element = leadElements.current.get(focusLeadId);
    if (!element || openId !== focusLeadId) return;
    // A refused reveal must land on the instruction and its result buttons, not somewhere above them. The site's smooth
    // scroll stopped short on phones (2026-12-28: 64px to 746px below the screen), so agents kept tapping other leads.
    const instruction = owedResult?.item === focusLeadId ? element.querySelector('[data-testid="lead-result-owed"]') : null;
    if (instruction) instruction.scrollIntoView?.({ behavior: "instant", block: "center" });
    else element.scrollIntoView?.({ behavior: "auto", block: "nearest" });
    element.focus({ preventScroll: true });
    setFocusLeadId(null);
  }, [focusLeadId, owedResult, q.isFetching, openId, pagination.page, pagination.items]);
  const filtersActive = !!(stage || policyOrder || category || search.trim() || stateFilter || bundleFilter || carrierFilter || posOnly || show !== "open");
  const resetFilters = () => { setStage(null); setCategory(""); setPolicyOrder(""); setSearch(""); setStateFilter(""); setBundleFilter(""); setCarrierFilter(""); setPosOnly(false); setShow("open"); setActiveId(null); };
  const owedHint = reveal.isError ? resultOwedHint(reveal.error) : null;
  const owedRow = owedHint ? rows.find(row => row.item_id === owedHint) : undefined;
  const owedMissing = !!owedHint && !owedRow;
  const refetchLeads = q.refetch;
  const resetReveal = reveal.reset;
  useEffect(() => {
    if (!owedHint) return;
    if (!owedRow) {
      // The list on screen is older than the server's answer. Load it once; this effect runs again with the row.
      if (!q.isFetching) void refetchLeads();
      return;
    }
    setWorkBundle(null);
    setCategory(""); setPolicyOrder(""); setSearch(""); setStateFilter(""); setBundleFilter(""); setCarrierFilter("");
    setSearchParams(params => { const next = new URLSearchParams(params); next.delete("category"); return next; }, { replace: true });
    setPosSourceFilter(""); setPosPolicyAge(""); setPosDepartedOnly(false);
    setStage(null); setShow("all");
    setActiveId(owedRow.item_id);
    setFocusLeadId(owedRow.item_id);
    setOwedResult({ item: owedRow.item_id, name: owedRow.first_name?.trim() || "this lead" });
    resetReveal();
    // q.isFetching is read, not watched: a finished refetch changes `rows`, which re-runs this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owedHint, owedRow, refetchLeads, resetReveal, setSearchParams]);
  const openIndex = visible.findIndex((r) => r.item_id === openId);
  const nextIndex = visible.findIndex((row, index) => index > openIndex && (show !== "open" || leadHasPhone(row)));
  nextInList.current = openIndex >= 0 && nextIndex >= 0 ? visible[nextIndex].item_id : null;
  openRef.current = openId;
  const actionable = useMemo(() => rows.filter((r) => inView(r, "open") && callableNow(r) && leadHasPhone(r)).sort((a, b) => calledFirst(a, b) || policyCompare(a,b) || compareLeadResponse(a, b, clock)), [rows, clock, inView, policyCompare, calledFirst]);
  const calledBefore = actionable.filter((r) => r.status !== "new").length;
  const nextLead = actionable[0];
  const callbacksDue = actionable.filter((r) => leadResponsePriority(r, clock).kind === "overdue").length;
  const missingPlans = actionable.filter((r) => leadResponsePriority(r, clock).kind === "followup_unplanned").length;
  const firstOutcomes = actionable.filter((r) => leadResponsePriority(r, clock).kind === "first_outcome").length;
  const workNextLead = () => {
    if (!nextLead || !q.isSuccess) return;
    resetFilters(); setPage(0); setActiveId(nextLead.item_id); setFocusLeadId(nextLead.item_id);
  };
  const closedOpen = rows.filter((r) => isOpenLead(r.status) && !heldReason(r) && !callableNow(r));
  const heldCount = rows.filter((r) => !!heldReason(r)).length;
  // Each pack's own count across the whole list (not just this page), for the bar on its header.
  const packCounts = new Map<string, { done: number; total: number }>();
  for (const r of rows) {
    const c = packCounts.get(r.bundle_id) ?? { done: 0, total: 0 };
    c.total += 1;
    if (r.status !== "new") c.done += 1;
    packCounts.set(r.bundle_id, c);
  }
  const groups: Array<{ id: string; name: string; note: string | null; format: string; leads: MyLead[] }> = [];
  for (const r of pagination.items) {
    // Keep the priority order across packs instead of regrouping later leads
    // ahead of an earlier deadline in another pack.
    const last = groups[groups.length - 1];
    const g = last?.id === r.bundle_id ? last : undefined;
    if (g) g.leads.push(r);
    else groups.push({ id: r.bundle_id, name: r.bundle_name, note: r.bundle_note, format: r.format, leads: [r] });
  }
  const dialerRequest = useMutation({
    mutationKey: ["my-leads", "dialerRequest"],
    meta: { silent: true },
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("apex_request_dialer_access");
      if (error) throw error;
      if (!data || typeof data !== "object" || !("request_id" in data)) throw new Error("The request receipt is missing.");
      return data;
    },
    onSuccess: () => toast.success("Dialer request saved. Track it in Support Desk."),
    onError: () => toast.error("Could not save the dialer request. Retry or use Support Desk."),
  });
  return (
    <div className="space-y-5 [&_button]:min-h-11 [&_input:not([type=checkbox])]:min-h-11">
      {/* my-leads-header: on phones the call button runs full width, then Refresh leads and More share one row at
          equal width (src/styles/lead-phone-reveal.css). From 640px up the toolbar is PageHeader's own. */}
      {!workBundle && <>
      <PageHeader
        className="my-leads-header"
        title="My Leads"
        subtitle={q.isSuccess ? `${rows.length.toLocaleString()} assigned · ${actionable.length.toLocaleString()} ready to call` : "Call, then record the result."}
        primaryAction={
          <div className="my-leads-header-actions flex min-w-0 flex-wrap items-center gap-2">
            {candidates.length > 0 && <Button type="button" className="my-leads-header-primary min-h-12"
              disabled={!userId || !q.isSuccess || set.isPending || reveal.isPending}
              onClick={()=>startCalls()}>
              <PhoneCall className="mr-2 size-4" aria-hidden />
              {candidates[0].item_id===resume ? "Resume calls" : "Call leads"} ({candidates.length})
            </Button>}
            {(manualOnly && fastList) || (q.isSuccess && !dialable.length && (manualOnly || !assignedQueue?.items.length)) ? null : <Button type="button" variant="outline" className="my-leads-header-primary min-h-11" disabled={!userId || ((manualOnly || !assignedQueue?.items.length) && (!q.isSuccess || q.isFetching || !dialable.length))} onClick={startAssignedQueue}>
              <PhoneCall className="mr-2 h-4 w-4" aria-hidden />
              {manualOnly ? `Call assigned leads (${dialable.length})` : assignedQueue?.items.length ? "Open assigned dialer queue" : fastList ? `Use browser dialer (${dialable.length})` : `Dial these leads (${dialable.length})`}
            </Button>}
            <Button type="button" variant="outline" disabled={q.isFetching}
              onClick={() => void q.refetch({ cancelRefetch: false })}>
              <RefreshCw className={cn("mr-2 h-4 w-4", q.isFetching && "motion-safe:animate-spin")} aria-hidden />
              {q.isFetching ? "Checking leads…" : "Refresh leads"}
            </Button>
          </div>
        }
        secondaryActions={<>
          <Button asChild variant="outline"><Link to="/dashboard/help?tab=desk&topic=lead-packs">Request a lead pack</Link></Button>
          {dialerRequest.isSuccess ? (
            <Button asChild variant="outline"><Link to="/dashboard/help?tab=desk">Track dialer request</Link></Button>
          ) : (
            <Button type="button" disabled={dialerRequest.isPending} onClick={() => dialerRequest.mutate()}>
              <Phone className="mr-2 h-4 w-4" aria-hidden />
              {dialerRequest.isPending ? "Requesting…" : "Get a Dialer"}
            </Button>
          )}
        </>}
      />
      {message && <p role="status" className="rounded-lg border p-3 text-sm">{message}</p>}
      {summaries.isError && <p role="alert" className="text-sm">Client notes did not load. <Button variant="outline" onClick={()=>void summaries.refetch()}>Retry notes</Button></p>}
      {manualOnly && dialable.length > 0 && <p className="text-sm text-muted-foreground" role="status">Call leads opens your phone app. Your browser dialer is not connected yet.</p>}
      <LeadStatePrompt />
      {newPaused > 0 && (
        <div ref={pausedNotice} role="alert" className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="new-numbers-paused">
          <p className="font-semibold text-foreground">New numbers are paused while Sam reviews your calls.</p>
          <p className="text-muted-foreground">
            {calledBefore > 0
              ? `You can still call leads you already opened. ${calledBefore === 1 ? "The 1 you called before is" : `The ${calledBefore} you called before are`} now first in the list.`
              : "None of the leads you already called can be called right now."}{" "}
            If you made a sale that is not posted yet, post it, then message Sam.
          </p>
          <Button asChild className="min-h-11"><Link to={helpRequestHref("new-numbers-paused")}>Message Sam</Link></Button>
        </div>
      )}
      {q.isSuccess && rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border/60 bg-muted/20 p-3 text-sm">
          <LeadRunScoreboard worked={myWorked} sold={mySold} toCall={actionable.length} />
          {callbacksDue > 0 ? (
            <Badge variant="outline" className="border-primary/40 bg-primary/10 font-normal text-primary" data-testid="callbacks-due">
              {callbacksDue} follow-up{callbacksDue === 1 ? "" : "s"} due, listed first
            </Badge>
          ) : <Badge variant="outline" className="opacity-60">Callbacks due 0</Badge>}
          {missingPlans > 0 && <Badge variant="outline" data-testid="followups-unplanned">{missingPlans} follow-up{missingPlans === 1 ? " needs" : "s need"} an agreed time</Badge>}
          {firstOutcomes > 0 && <Badge variant="outline" data-testid="first-outcomes-pending">{firstOutcomes} awaiting a first outcome</Badge>}
          {nextLead && <Button type="button" size="sm" onClick={workNextLead}>Work next lead <ArrowRight className="size-4" aria-hidden="true" /></Button>}
          <span className="text-muted-foreground">
            Open the call, then save the actual outcome. Opening the phone app alone does not record a result.
          </span>
        </div>
      )}
      {heldCount > 0 && <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="lead-holds">
        {heldCount} lead{heldCount === 1 ? " is" : "s are"} held from contact. Open Held to review the reason; calling and pipeline actions are disabled.
      </div>}
      {closedOpen.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="calling-hours-closed">
          <p className="font-semibold text-foreground">
            {closedOpen.length} lead{closedOpen.length === 1 ? " is" : "s are"} on your list but can't be called yet: it is outside calling hours where {closedOpen.length === 1 ? "that client lives" : "those clients live"}.
          </p>
          <p className="mt-1 text-muted-foreground">
            Leads can be called 8 AM to 9 PM in the client's own time zone (a few states close at 8 PM or earlier, as their law says). The next ones open {opensLabel(earliestOpening(closedOpen))} (your time).
          </p>
        </div>
      )}
      {q.isLoading ? (
        <div className="space-y-2">{[1, 2, 3, 4].map((n) => <Skeleton key={`lead-sk-${n}`} className="h-20 w-full" />)}</div>
      ) : q.isError ? (
        <QueryState status="error" label="your leads" error="Your leads did not load. Check your connection and try again." onRetry={() => void q.refetch()} />
      ) : rows.length === 0 ? (
        <><EmptyState icon={<Inbox className="h-6 w-6" />} title="No leads assigned to you yet." description="Your first pack will show here." />
        <div className="flex flex-wrap gap-2 text-muted-foreground">{[...leadKinds.map(([,label]) => label), ...Object.values(stages), "Callbacks due"].map(label =>
          <Badge key={label} variant="outline" className="opacity-60">{label} (0)</Badge>)}</div></>
      ) : (
        <>
          <section aria-label="Filter your leads" className="space-y-4 rounded-2xl border border-border bg-card p-4">
            <CarrierFilterBar counts={choices.carrier.counts} value={carrierFilter} onChange={(carrier) => { setCarrierFilter(carrier); setActiveId(null); }} />
            <LeadSearchField value={search} onChange={(value) => { setSearch(value); setActiveId(null); }} label="Find a lead" placeholder="Search name, state, pack or source…" testId="lead-search" />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <LeadFilterSelect label="Lead category" value={posOnly ? "pos" : category} onChange={value => {
                setCategory(value === "pos" ? "" : value); setPosOnly(value === "pos");
              }}>
                <option value="">All categories ({choices.kind.get()})</option>
                {leadKinds.map(([key,label]) => <option key={key} value={key} disabled={!choices.kind.get(key)}>{label} ({choices.kind.get(key)})</option>)}
              </LeadFilterSelect>
              <PolicyOrder order={policyOrder} change={v=>{setPolicyOrder(v);setActiveId(null);}} />
              {posOnly && <LeadFilterSelect label={fastList ? "Policy source" : "POS source"} value={posSourceFilter} onChange={(value) => { setPosSourceFilter(value); setActiveId(null); }}>
                <option value="">All sources ({choices.source.get()})</option>{posSources.map(source => <option key={source} value={source} disabled={!choices.source.get(source)}>{source} ({choices.source.get(source)})</option>)}
              </LeadFilterSelect>}
              {posOnly && <LeadFilterSelect label="Policy age" value={posPolicyAge} onChange={(value) => { setPosPolicyAge(value); setActiveId(null); }}>
                <option value="">All policy ages ({choices.age.get()})</option>{POS_POLICY_AGE_OPTIONS.map(option => <option key={option.value} value={option.value} disabled={!choices.age.get(option.value)}>{option.label} ({choices.age.get(option.value)})</option>)}
              </LeadFilterSelect>}
              {posOnly && <label className="flex min-h-11 items-center gap-2 self-end text-sm">
                <input type="checkbox" checked={posDepartedOnly} disabled={!posDepartedOnly && !choices.departed} onChange={event => { setPosDepartedOnly(event.target.checked); setActiveId(null); }} />
                Departed agents only ({choices.departed})
              </label>}
              <LeadFilterSelect label="Lead state" value={stateFilter} onChange={(value) => { setStateFilter(value); setActiveId(null); }}>
                <option value="">All states ({choices.state.get()})</option>{states.map((state) => <option key={state} value={state} disabled={!choices.state.get(state)}>{state} ({choices.state.get(state)})</option>)}
              </LeadFilterSelect>
              <LeadFilterSelect label="Lead pack" value={bundleFilter} onChange={(value) => { setBundleFilter(value); setActiveId(null); }}>
                <option value="">All packs ({choices.pack.get()})</option>{bundles.map(([id, name]) => <option key={id} value={id} disabled={!choices.pack.get(id)}>{cleanPackName(name)} ({choices.pack.get(id)})</option>)}
              </LeadFilterSelect>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Lead work status">
                {SHOW.map((s) => <Button key={s.key} type="button" className="h-11 rounded-full" variant={!stage && show === s.key ? "default" : "outline"}
                  disabled={!count(s.key)} aria-pressed={!stage && show === s.key} data-testid={`show-${s.key}`} onClick={() => { setStage(null); setShow(s.key); setActiveId(null); }}>{s.label} ({count(s.key)})</Button>)}
              </div>
              {filtersActive && <Button type="button" variant="ghost" className="h-11" onClick={resetFilters}>Reset filters</Button>}
            </div>
            <div role="group" aria-label="Filter by stage" className="flex flex-wrap gap-1">
              {stageKeys.map(key => <Button key={key} type="button" size="sm" className="h-11 rounded-full" disabled={!choices.stage.get(key) && stage !== key}
                aria-pressed={key === stage} variant={key === stage ? "default" : "outline"}
                onClick={() => { setStage(key === stage ? null : key); setActiveId(null); }}>
                {stages[key]} ({choices.stage.get(key)})
              </Button>)}
            </div>
            <p className="text-sm text-muted-foreground" role="status">{visible.length.toLocaleString()} matching lead{visible.length === 1 ? "" : "s"} · {rows.length.toLocaleString()} assigned</p>
          </section>
          {/* The strip counts the whole list, whatever the filters show, and sits 12px over the first pack. */}
          <div className="space-y-3">
          <LeadResultStrip rows={rows} resultSaves={resultSaves} />
          {groups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center">
              <p className="font-medium">{search.trim() ? `No lead in this view matches “${search.trim()}”.` : posOnly && !posSources.length ? "No policyholders are assigned to you." : "No leads match this view."}</p>
              <p className="mt-1 text-sm text-muted-foreground">Try another search or filter. All includes completed, held and after-hours leads.</p>
              <Button type="button" variant="outline" className="mt-3 h-11" onClick={() => { resetFilters(); setShow("all"); }}>Show all assigned leads</Button>
            </div>
          ) : (
            <div className="space-y-6">
            {groups.map((g) => (
              <GlassCard key={`${g.id}:${g.leads[0].item_id}`} className="p-0">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-base font-semibold">{cleanPackName(g.name)}</span>
                      <span className="text-xs font-normal text-muted-foreground">{(() => { const n = choices.displayedPacks.get(g.id); return `${n} lead${n === 1 ? "" : "s"}`; })()}</span>
                      <PackProgress done={packCounts.get(g.id)?.done ?? 0} total={packCounts.get(g.id)?.total ?? 0} />
                    </div>
                    {g.note && <p className="mt-1 text-xs italic text-amber-300/90">“{g.note}”</p>}
                  </div>
                  {(() => {
                    if (groups.find(group => group.id === g.id) !== g) return null;
                    const selected = visible.filter((r) => r.bundle_id === g.id);
                    const fresh = selected.filter((r) => r.status === "new" && callableNow(r) && leadResponsePriority(r, clock).kind === "first_outcome" && leadHasPhone(r));
                    return fresh.length > 0 ? (
                      <Button type="button" size="sm" onClick={() => { setCompleted(new Set()); setBatchStart(0); setRunSold(0); setWorkLeadIds(new Set(fresh.map((r) => r.item_id))); setWorkBundle(g.id); }}>
                        <PhoneCall className="mr-1.5 h-3.5 w-3.5" /> Work leads ({fresh.length})
                      </Button>
                    ) : null;
                  })()}
                </div>
                <ul className="divide-y divide-border/60 border-t border-border/60 text-sm">
                  {g.leads.map((l) => {
                    const hoursOpen = callableNow(l) && (l.attrs?.closes_at === undefined || withinHours(l,clock));
                    const allowCall = canDial(l.status) && hoursOpen && leadHasPhone(l);
                    const open = openId === l.item_id;
                    const response = leadResponsePriority(l, clock);
                    const leadName = [l.first_name, l.last_name].filter(Boolean).join(" ") || "Name not on file";
                    return (
                      <li key={l.item_id} ref={(element) => { if (element) leadElements.current.set(l.item_id, element); else leadElements.current.delete(l.item_id); }} tabIndex={-1} className={cn("border-l-4 px-4 py-3 transition-colors hover:bg-muted/10 focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]", carrierTone(leadCarrier(l)).stripe, open && "bg-muted/20")} data-testid="lead-row" data-open={open ? "true" : "false"}>
                        <div className="flex items-start gap-3">
                        <LeadAvatar lead={l} />
                        <div className="min-w-0 flex-1 space-y-1.5 py-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-base font-semibold leading-tight">{leadName}</span>
                            <strong className="rounded-md bg-muted px-2 text-sm tabular-nums">Age {l.age ?? "unknown"}</strong>
                          </div>
                          <LeadHeadline lead={l} state={l.state} />
                          {snapshot(l)}
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {allowCall ? dialControl(l) : (
                            <span className="text-muted-foreground">
                              {heldReason(l) || (canDial(l.status) && !hoursOpen ? `Calling hours closed, opens ${opensLabel(l.callable_at)}` : "Phone unavailable")}
                            </span>
                          )}
                          <Badge variant="secondary">{stages[callStage(l)]}</Badge>
                          <span className="text-muted-foreground">{["new","sold","not_interested","bad_number"].includes(l.status) ? "" : leadStatusLabel(l.status)}{l.status_note ? `: ${l.status_note}` : ""}</span>
                          {isOpenLead(l.status) && !heldReason(l) && <span className={cn("text-xs", response.kind === "overdue" ? "font-semibold text-destructive" : "text-muted-foreground")} data-testid="lead-response-state">
                            {response.label}{response.dueAt ? ` · ${new Date(response.dueAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}${theirTime(l.state, response.dueAt)}` : ""}
                          </span>}
                          </div>
                        </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setActiveId(open ? "" : l.item_id)}
                            aria-expanded={open}
                            aria-label={open ? `Close ${leadName}` : `Open ${leadName}`}
                            data-testid="lead-toggle"
                            className="h-11 w-11 shrink-0 text-muted-foreground"
                          >
                            <ChevronDown className={cn("h-5 w-5 transition-transform", open && "rotate-180")} />
                          </Button>
                        </div>
                        {open && (
                        <div className="space-y-2 pb-1.5 pt-1" data-testid="lead-panel">
                          {isOpenLead(l.status) && !heldReason(l) && <p className="text-sm font-medium" data-testid="lead-next-action">Next: {response.nextAction}</p>}
                          <button
                            type="button"
                            onClick={() => setDetailOpen((s) => { const n = new Set(s); if (n.has(l.item_id)) n.delete(l.item_id); else n.add(l.item_id); return n; })}
                            className="inline-flex min-h-11 items-center gap-0.5 text-xs text-primary hover:underline"
                          >
                            Full info <ChevronDown className={cn("h-3 w-3 transition-transform", detailOpen.has(l.item_id) && "rotate-180")} />
                          </button>
                        {detailOpen.has(l.item_id) && (
                          <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                            {clientFile(l)}
                          </div>
                        )}
                        <LeadFacts lead={l} skipHeadline />
                        {l.status !== "do_not_call" && (!heldReason(l) || needsNewNumber(l)) && (
                          <LeadContactFix key={`${l.item_id}:${l.status}`} lead={l} onSaved={(result) => contactSaved(l, result, false)} />
                        )}
                        {!workBundle && capture(l)}
                        {owedResult?.item === l.item_id && (
                          <div data-testid="lead-result-owed" className="my-lead-owed flex-wrap">
                            <p role="status" className="flex min-w-0 items-center gap-2">
                              <ArrowDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span><strong>Tap what happened with {owedResult.name}.</strong> Your next lead opens right after.</span>
                            </p>
                            {/* 2026-12-31: an agent opened a number, never called it, and was refused 7 other leads in a row.
                                Every button here was a call result, and the number sat above the screen. */}
                            <div className="flex w-full flex-wrap items-center gap-x-2 text-sm" data-testid="lead-owed-call">
                              <span>Not called yet?</span>{dialControl(l)}
                            </div>
                          </div>
                        )}
                        <div className="space-y-2">
                          <div className={cn("flex flex-wrap items-center gap-2", owedResult?.item === l.item_id && "my-lead-owed-actions")}>
                            {LEAD_STATUS_BUTTONS.map((b) => (
                              <Button key={b.key} type="button" size="sm" variant={l.status === b.key ? "default" : "outline"} disabled={set.isPending || (!!heldReason(l) && b.key !== "do_not_call")} onClick={() => logOutcome(l.item_id, b.key)}>{b.label}</Button>
                            ))}
                            <Button type="button" size="sm" variant={recordingFor === l.item_id ? "default" : "outline"} onClick={() => setRecordingFor((c) => (c === l.item_id ? null : l.item_id))}>
                              <Mic className="mr-1 h-3.5 w-3.5" />{recordingFor === l.item_id ? "Close recorder" : "Record the call"}
                            </Button>
                            <CallScriptSheet clientFirstName={l.first_name} veteran={isVeteranLead(l)} />
                            {recordings[l.item_id] && (
                              <Badge variant="outline" className="bg-green-600/15 border-green-600/40 text-green-300"><Check className="mr-1 h-3 w-3" />recorded</Badge>
                            )}
                            {pipelineButton(l.item_id, l.status, !!heldReason(l))}
                            <Input value={notes[l.item_id] ?? ""} onChange={(e) => editNote(l.item_id,e.target.value)} placeholder="Note (saved with the next tap)" className="h-11 min-w-[12rem] flex-1" maxLength={300} aria-label="Note" />
                          </div>
                          {scheduleOutcome(l.item_id)}
                          {revealed?.item === l.item_id && <LeadCallEvidence itemId={l.item_id} />}
                          {recordingFor === l.item_id && (
                            <CallCenterVoiceRecorder key={l.item_id} {...recorderProps(l.item_id)} className="rounded-lg border border-border/60 p-3" />
                          )}
                        </div>
                        {isOpenLead(l.status) && !heldReason(l) && <LeadFollowUp key={`${l.item_id}:${String(l.attrs?.callback_at ?? "")}:${String(l.attrs?.next_action ?? "")}`} itemId={l.item_id} state={l.state} context={l.attrs} onSaved={countResultSave} />}
                        </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </GlassCard>
            ))}
            </div>
          )}
          </div>
          <LeadPagination {...pagination} onPageChange={(page) => { setActiveId(null); pagination.setPage(page); }} label="Assigned leads" />
        </>
      )}
      </>}
      {sale && <SubmitDealDialog key={sale.initialClient.leadItem} {...sale} trigger={<button hidden type="button">Post deal</button>}
        autoOpen onOpenChange={open => { if (!open) setSale(null); }} />}
      {workBundle && (() => {
        const batch = workBundle === "*";
        const pack = rows.filter((r) => (batch || r.bundle_id === workBundle) && workLeadIds.has(r.item_id));
        if (pack.length === 0) return <Button onClick={closeRun}>Back to my leads</Button>;
        const saving = set.isPending && !set.isPaused ? set.variables.item : null;
        // Freeze order on entry. A tap or note edit must never move the
        // person on the phone while their result is outstanding.
        const order = new Map([...workLeadIds].map((id,index)=>[id,index]));
        const queue = pack.filter((r) => r.status === "new" && callableNow(r) && leadHasPhone(r))
          .concat(batch ? pack.filter(row=>row.status !== "new") : [])
          .filter(row=>row.item_id!==saving && !completed.has(row.item_id) && inView(row,"open")
            && withinHours(row,clock) && leadHasPhone(row))
          .sort((a,b)=>(order.get(a.item_id) ?? 0)-(order.get(b.item_id) ?? 0));
        const waiting = pack.filter((r) => isOpenLead(r.status) && !completed.has(r.item_id) && !heldReason(r) && !callableNow(r));
        const held = pack.filter((r) => !!heldReason(r));
        const cur = queue[0] ?? null;
        const workedN = pack.filter((r) => r.status !== "new").length;
        const worked = batch ? completed.size-batchStart : workedN;
        const soldN = batch ? runSold : pack.filter((r) => r.status === "sold").length;
        const remaining = (row:MyLead) => !completed.has(row.item_id) && !workLeadIds.has(row.item_id);
        const more = candidates.some(remaining);
        const other = !more && actionable.some(remaining);

        return (
          <div className="fixed inset-0 z-50 !mt-0 flex min-w-0 flex-col bg-background text-foreground" data-testid="call-workspace">
            <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{batch ? "Call leads" : cleanPackName(pack[0].bundle_name)}</p>
                <p className="text-xs text-muted-foreground">{worked} of {pack.length} worked{soldN > 0 ? ` · ${soldN} sold` : ""}</p>
              </div>
              {cur && <Button type="button" size="sm" className="min-h-11" variant="outline" onClick={() => {
                resultButtons.current?.scrollIntoView({block:"center"});
                resultButtons.current?.focus({preventScroll:true});
              }}>Results <ArrowDown className="size-4" aria-hidden /></Button>}
              <Button type="button" size="icon" className="size-11" variant="ghost" onClick={closeRun} aria-label="Close work mode"><X className="h-5 w-5" /></Button>
            </div>
            <div className="h-1 w-full bg-muted"><div className="h-1 bg-primary motion-safe:transition-all" style={{ width: `${pack.length ? Math.round((worked / pack.length) * 100) : 0}%` }} /></div>
            <div key={cur?.item_id ?? "complete"} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pb-32 [&:has(input:focus)]:pb-[35dvh] [&:has(textarea:focus)]:pb-[35dvh]">
              <div className="mx-auto w-full max-w-4xl space-y-2 p-3 pb-8 sm:p-5">
                <CallRun actor={captureReady ? userId : undefined} next={queue[1]?.item_id} current={cur?.item_id ?? (saving ? undefined : "")}/>
                {message && <p role="status" className="text-sm">{message}</p>}
                {set.isPending && !message && <p role="status" className="text-sm text-muted-foreground">{set.isPaused ? "Will save when you are back online" : "Saving result…"}</p>}
                {cur ? (
                  <>

                    <div className="min-w-0 space-y-1 rounded-xl border bg-card px-3 py-2 text-card-foreground">
                      <h2 className="break-words text-2xl font-semibold leading-tight">
                        {[preview?.item === cur.item_id ? preview.data.first_name || cur.first_name : cur.first_name,
                          preview?.item === cur.item_id ? preview.data.last_name || cur.last_name : cur.last_name].filter(Boolean).join(" ") || "Name not on file"}
                        <span className="ml-2 inline-flex items-center gap-2">
                              <strong className="rounded-md bg-muted px-2 text-base tabular-nums">Age {cur.age ?? "unknown"}</strong> {cur.state}
                            </span>
                      </h2>
                      <LeadHeadline lead={cur} state={null} />
                      <CallContext lead={cur} clock={clock} />
                      {snapshot(cur)}
                    </div>
                    <div className="grid min-w-0 gap-2 md:grid-cols-2 md:gap-5">
                    <div className="min-w-0 space-y-1">
                      {capture(cur)}
                      <details className="rounded-xl border">
                        <summary className="min-h-11 cursor-pointer p-3 text-sm font-medium">Client file, phone and follow-up</summary>
                        <div className="space-y-2 p-3">
                          <LeadFacts lead={cur} skipHeadline />
                          {revealed?.item === cur.item_id && <LeadCallEvidence itemId={cur.item_id} />}
                          <LeadContactFix key={cur.item_id} lead={cur} large onSaved={(result) => contactSaved(cur, result, true)} />
                          {cur.attrs?.readymode_number === true && (
                            <p className="text-xs text-muted-foreground" data-testid="replaced-number-note">
                              This number reached them on a past call.
                            </p>
                          )}
                          {cur.bundle_note && <p className="text-sm italic text-amber-300/90">“{cur.bundle_note}”</p>}
                          <div className="space-y-2">
                            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Client file</p>
                            {clientFile(cur)}
                            <LeadFollowUp key={cur.item_id} itemId={cur.item_id} state={cur.state} context={cur.attrs} onSaved={countResultSave} />
                          </div>
                        </div>
                      </details>
                    </div>
                    <div className="min-w-0 space-y-2">
                    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2">
                      {dialControl(cur, true)}
                      <CallScriptSheet clientFirstName={cur.first_name} veteran={isVeteranLead(cur)} size="sm" className="h-12 px-2" />
                    </div>
                          <Input
                            value={notes[cur.item_id] ?? ""}
                            onChange={(e) => editNote(cur.item_id,e.target.value)}
                            placeholder="Add a note with this result" className="h-11 text-base"
                            maxLength={300}
                            aria-label="Note"
                          />
                      {scheduleOutcome(cur.item_id)}
                      <ResultHotkeys count={HOTKEY_RESULTS.length} disabled={!!sale || set.isPending || schedule?.item === cur.item_id}
                        onPick={(index) => logOutcome(cur.item_id, HOTKEY_RESULTS[index].key)} />
                      <div className="grid grid-cols-2 gap-1" data-testid="work-mode-results" ref={resultButtons} tabIndex={-1} role="group" aria-label="Choose a result to open the next lead">
                        {LEAD_STATUS_BUTTONS.map((b, index) => (
                          <Button
                            key={b.key}
                            type="button"
                            variant={b.key === "sold" ? "default" : "outline"}
                            className={cn("h-11 min-w-0 px-1", b.key === "do_not_call" && "col-span-full")}
                            disabled={set.isPending}
                            onClick={() => logOutcome(cur.item_id, b.key)}
                            aria-keyshortcuts={index < HOTKEY_RESULTS.length ? String(index + 1) : undefined}
                          >
                            {index < HOTKEY_RESULTS.length && (
                              <kbd className="mr-2 hidden rounded border border-current/30 px-1.5 text-[11px] font-normal opacity-60 sm:inline" aria-hidden="true">{index + 1}</kbd>
                            )}
                            {b.label}
                          </Button>
                        ))}
                      </div>
                      <details className="rounded-xl border">
                        <summary className="min-h-11 cursor-pointer p-3 text-sm font-medium">Recording and pipeline</summary>
                        <div className="space-y-2 p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button type="button" size="sm" variant={recordingFor === cur.item_id ? "default" : "outline"} onClick={() => setRecordingFor((c) => (c === cur.item_id ? null : cur.item_id))}>
                              <Mic className="mr-1 h-3.5 w-3.5" />{recordingFor === cur.item_id ? "Close recorder" : "Record the call"}
                            </Button>
                            {recordings[cur.item_id] && (
                              <Badge variant="outline" className="bg-green-600/15 border-green-600/40 text-green-300"><Check className="mr-1 h-3 w-3" />recorded</Badge>
                            )}
                            {pipelineButton(cur.item_id, cur.status, !!heldReason(cur))}
                          </div>
                          {recordingFor === cur.item_id && (
                            <CallCenterVoiceRecorder key={cur.item_id} {...recorderProps(cur.item_id)} className="rounded-lg border border-border/60 p-3" />
                          )}
                        </div>
                      </details>
                    </div>
                      <p className="hidden text-xs text-muted-foreground sm:col-span-full sm:block">Press 1 to {HOTKEY_RESULTS.length} to log a result. Tap Do not call to stop future calls.</p>
                    </div>
                  </>
                ) : saving ? (
                  <div className="space-y-3"><Skeleton className="h-9 w-48"/><Skeleton className="h-12 w-full"/><Skeleton className="h-40 w-full"/></div>
                ) : (
                  <div className="flex flex-col items-center gap-3 py-16 text-center">
                    <Trophy className="h-10 w-10 text-primary" />
                    {held.length > 0 && <p className="text-sm text-amber-300">{held.length} held lead{held.length === 1 ? "" : "s"}. Return to the list to review the hold reasons.</p>}
                    {waiting.length > 0 ? (
                      <>
                        <h2 className="text-xl font-semibold">Calling hours are closed for the rest of this pack.</h2>
                        <p className="text-sm text-muted-foreground" data-testid="work-mode-hours-closed">{waiting.length} lead{waiting.length === 1 ? "" : "s"} left. The next ones open {opensLabel(earliestOpening(waiting))} (your time).</p>
                      </>
                    ) : (
                      <>
                        <h2 className="text-xl font-semibold">Run complete</h2>
                        <p className="text-sm text-muted-foreground">{worked} {worked === 1 ? "result" : "results"} saved · {soldN} sold</p>
                        {(more || other) && <Button type="button" className="min-h-12" onClick={()=>startCalls(true,other)}>
                          {other ? "Keep calling outside this filter" : "Keep calling"}
                        </Button>}
                      </>
                    )}
                    <Button type="button" onClick={closeRun}>Back to my leads</Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}


function LeadCallEvidence({ itemId }: { itemId: string }) {
  const evidence = useQuery({
    queryKey: ["my-lead-call-evidence", itemId],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<{
        revealed_at: string | null; dial_opened_at: string | null; readymode_match_at: string | null;
      }>("my_lead_call_evidence", { p_item: itemId });
      if (error) throw error;
      return data;
    },
  });
  const status = evidence.isError ? "Call status unavailable"
    : evidence.data?.readymode_match_at ? "Call matched"
    : evidence.data?.dial_opened_at ? "Call app opened · awaiting a call match"
    : "Number revealed · call status pending";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span role="status">{status}</span>
      <Button type="button" size="sm" variant="ghost" disabled={evidence.isFetching} onClick={() => void evidence.refetch()}>Refresh call status</Button>
    </div>
  );
}

type SourcePolicyObservation = Record<string, unknown> & { observation_id: string };

/** Source policies stay observations until separately verified by the carrier. */
function LeadDetailGrid({ itemId, context, age }: { age: number | null; itemId: string; context: Record<string, unknown> | null }) {
  const source = useQuery({
    queryKey: ["my-lead-source-history", itemId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_lead_source_history" as never, { p_item: itemId } as never);
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as unknown as SourcePolicyObservation[];
    }, staleTime: 300_000,
  });
  return <div className="space-y-4">
    <LeadBaseDetailGrid age={age} itemId={itemId} />
    {source.isError ? <p className="text-xs text-destructive">Source history did not load. Refresh to try again.</p>
      : (source.data?.length ?? 0) > 0 && <section className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-medium">Source policy history</h3>
        <p className="text-xs text-muted-foreground">Supplier-reported ownership. Source dates and status do not verify an active policy. Amounts with an unknown cadence are not monthly or annual premium.</p>
        {source.data?.map((row) => <dl key={row.observation_id} className="grid gap-x-4 gap-y-1 rounded border p-2 text-xs sm:grid-cols-2">
          {Object.entries(row).filter(([key, value]) => !HIDDEN_SOURCE_KEYS.has(key) && value != null && value !== "").map(([key, value]) => <div key={key}>
            <dt className="text-muted-foreground">{prettyKey(key)}</dt><dd className="break-words">{prettyVal(key, value)}</dd>
          </div>)}
        </dl>)}
      </section>}
  </div>;
}

/** " (3:00 PM for them)" on a scheduled lead, or nothing when the state is unknown. */
function theirTime(state: string | null | undefined, at: string | number | Date) {
  const theirs = clientCallTime(state, new Date(at));
  return theirs ? ` (${theirs.time} for them)` : "";
}

function ClientTime({ state, at }: { state?: string | null; at: Date }) {
  const theirs = clientCallTime(state, at);
  return theirs && <span className={cn("block text-xs", theirs.ok ? "text-muted-foreground" : "font-semibold text-destructive")} role={theirs.ok ? undefined : "alert"} data-testid="client-call-time">{clientCallTimeText(theirs)}</span>;
}

function ScheduleLeadOutcome({ state, status, pending, onCancel, onSave }: {
  state?: string | null;
  status: string;
  pending: boolean;
  onCancel: () => void;
  onSave: (callbackAt: string) => void;
}) {
  const [when, setWhen] = useState("");
  const time = new Date(when).getTime();
  const label = status === "appointment" ? "Appointment" : "Callback";
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
      <label className="space-y-1 text-sm">
        <span>{label} date and time (your local time)</span>
        <Input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} />
      </label>
      <Button type="button" size="sm" disabled={pending || !(time > Date.now()) || clientCallTime(state, new Date(when))?.ok === false} onClick={() => onSave(new Date(time).toISOString())}>Save {label.toLowerCase()}</Button>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
      <div className="basis-full"><ClientTime state={state} at={new Date(when)} /></div>
    </div>
  );
}

// onSaved: a follow-up saved with a callback time is a result (the lead becomes a Callback).
function LeadFollowUp({ itemId, state, context, onSaved }: { itemId: string; state?: string | null; context: Record<string, unknown> | null; onSaved?: () => void }) {
  const qc = useQueryClient();
  const [saved] = useState(() => {
    if (typeof context?.callback_at !== "string") return "";
    const date = new Date(context.callback_at);
    return Number.isNaN(date.getTime()) ? "" : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [callback, setCallback] = useState(saved);
  // A new time has to be ahead of now and in the client's day. An old one can stay while the next action changes.
  const badTime = callback !== "" && callback !== saved && (!(new Date(callback).getTime() > Date.now()) || clientCallTime(state, new Date(callback))?.ok === false);
  const [action, setAction] = useState(typeof context?.next_action === "string" ? context.next_action : "");
  const save = useMutation({
    mutationKey: ["my-leads", "save"],
    meta: { silent: true },
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("lead_bundle_followup_set" as never, {
        p_item: itemId, p_callback_at: callback ? new Date(callback).toISOString() : null,
        p_next_action: action.trim() || null,
      } as never);
      if (error) throw new Error(error.message);
      if ((data as { ok?: boolean } | null)?.ok !== true) throw new Error("Follow-up could not be confirmed. Refresh before retrying.");
    },
    onSuccess: () => { toast.success("Follow-up saved"); onSaved?.(); qc.invalidateQueries({ queryKey: MY_LEADS_QUERY_KEY }); },
    onError: () => toast.error("Follow-up could not be confirmed. Check your calendar before retrying."),
  });
  return <section className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">Follow-up plan</h3>
    <label className="block text-xs text-muted-foreground">Callback time (your local time)
      <Input type="datetime-local" aria-label="Callback time" value={callback} onChange={(e) => setCallback(e.target.value)} />
      {callback && <ClientTime state={state} at={new Date(callback)} />}
    </label>
    <Input aria-label="Next action" placeholder="Next action" maxLength={500} value={action} onChange={(e) => setAction(e.target.value)} />
    <Button type="button" size="sm" variant="outline" disabled={save.isPending || badTime} onClick={() => save.mutate()}>Save follow-up</Button>
  </section>;
}
