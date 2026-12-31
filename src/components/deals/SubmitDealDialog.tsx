import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Clock3, FilePlus2, FileCheck2, Loader2, Plus, Search, Trash2, UserCheck, WifiOff } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { PendingSharedDeals } from "@/components/deals/PostedDealPartners";
import { EthosPolicyReview } from "@/components/deals/EthosPolicyReview";
import { useAuth } from "@/hooks/useAuth";
import { useMyDownline } from "@/hooks/useMyDownline";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PREMIUM_VS_FACE_ERROR, premiumCoversFace } from "@/lib/dealAmounts";
import { birthDateHint, startDateHint } from "@/lib/dealDates";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import { announcePostedDealReceipt } from "@/lib/dealCelebrations";
import { WinActionButton } from "@/components/celebrations/WinActionButton";
import { normalizePolicyNumber, sanitizePolicyInput, carrierPolicyNumberError } from "@/lib/policyNumber";
import { parseFinancePolicyBook, policyNameKey } from "@/lib/financePolicyBook";
import { LEAD_TYPES } from "@/lib/leadTypes";
import { FIRST_RETRY_DELAY_MS, IN_PROGRESS_RETRY_MS, enqueue, isInFlight, isOffline, isTransportError, markInFlight } from "@/lib/offlineQueue";
import { TeamLookupError } from "@/components/shared/TeamLookupError";
import { COVERAGE_REVIEW_QUERY_KEY, readCoverageHold, type CoverageHold } from "@/lib/dealCoverageReview";
import { DealReferralRows } from "@/components/deals/DealReferralRows";
import { cleanUsPhone, phoneProblem } from "@/lib/leadContact";

type PremiumMode = "annual" | "semiannual" | "quarterly" | "monthly" | "single_pay" | "other";
type PaymentMethod = "" | "bank_draft" | "credit_card" | "debit_card" | "direct_express" | "check" | "social_security";
type PolicyStatus = "Issued, Not Paid" | "Active" | "In Review" | "Pending" | "Approved" | "Lapse Pending" | "Lapsed" | "Cancelled" | "Withdrawn" | "Not Taken" | "Postponed" | "Declined";
type DealSection = "client" | "policy" | "premium" | "evidence" | "review";
type ClientMode = "new" | "existing";

interface ClientHit {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  date_of_birth: string | null;
}

interface BeneficiaryForm {
  id: string;
  firstName: string;
  lastName: string;
  relationship: string;
  allocationPct: string;
}

interface DealForm {
  clientFirstName: string;
  clientLastName: string;
  clientPhone: string;
  clientDob: string;
  carrierId: string;
  splitPartnerAgentId: string;
  splitSharePercent: string;
  splitUsePartnerPortal: boolean;
  product: string;
  policyNumber: string;
  policyNumberPending: boolean;
  applicationDate: string;
  effectiveDate: string;
  leadSource: string;
  policyStatus: PolicyStatus;
  policyStatusSelected?: boolean;
  premiumMode: PremiumMode;
  paymentMethod: PaymentMethod;
  draftDay: string;
  modalPremium: string;
  annualizedPaidPremium: string;
  annualizedCommissionablePremium: string;
  faceAmount: string;
  calculationNeedsReview: boolean;
  communityCaption: string;
  notes: string;
  /** Optional, POS sales only. An email here means the sale replaces an old policy: the saved post
   *  carries these and the client is emailed the steps to cash the old policy out. */
  replacesOldPolicy: boolean;
  clientEmail: string;
  replacedCompany: string;
  replacedPolicyNumber: string;
  beneficiaries: BeneficiaryForm[];
}

interface AgentOption {
  id: string;
  displayName: string;
  managerId: string | null;
}

interface EvidenceRow {
  id: string;
  draft_id: string;
  object_path: string;
  original_file_name: string;
  size_bytes: number;
  scan_status: string;
}

interface Receipt {
  dealId: string;
  status: string;
  downstreamState: string;
  correlationId: string;
  coverageMatches?: number;
  pipelineLinked?: boolean;
  compSplit?: boolean;
  partnerInitiated?: boolean;
  sharePending?: boolean;
  autoShared?: boolean;
  sharedWith?: string;
  yourSharePercent?: number;
}

/** Another agent's posted deal that matches the client being typed. "proven" is
 * shared the moment it posts; "likely" waits for the writing agent. */
interface ShareMatch {
  writer_agent_id: string;
  writer_name: string;
  strength: "proven" | "likely";
  matched_on: string;
}

/** Why this deal is on the device instead of confirmed by the server. The copy
 *  must say which, because "waiting for internet" on a connected laptop reads as
 *  a lie and sends the agent to re-post. */
type OfflineReason = "offline" | "server_busy" | "still_saving";

interface OfflineReceipt {
  localId: string;
  label: string;
  reason: OfflineReason;
}

const OFFLINE_REASON_COPY: Record<OfflineReason, { dialogTitle: string; description: string; title: string; body: string; syncStatus: string; toast: string }> = {
  offline: {
    dialogTitle: "Deal waiting to sync",
    description: "This deal is stored on this device and has not been recorded by the server yet.",
    title: "Saved on this device",
    body: "Keep this device signed in. It will submit automatically when internet returns, using the same duplicate-safe key.",
    syncStatus: "Waiting for internet",
    toast: "Saved on this device. The deal will post automatically when internet returns.",
  },
  server_busy: {
    dialogTitle: "Deal saved on this device",
    description: "This deal is stored on this device and has not been recorded by the server yet.",
    title: "Saved, retrying in the background",
    body: "The server was busy or the connection dropped before it answered. This device retries on its own with a growing pause, using the same duplicate-safe key, so nothing is counted twice.",
    syncStatus: "Retrying with a growing pause",
    toast: "The server is busy. Your deal is saved on this device and will retry on its own. Nothing is counted twice.",
  },
  still_saving: {
    dialogTitle: "Deal still saving",
    description: "This device has not yet confirmed that the server recorded this deal.",
    title: "The server is still saving this deal",
    body: "An earlier attempt is still running on the server. This device checks back for its receipt with the same duplicate-safe key; it will not send the deal twice.",
    syncStatus: "Confirming the server's copy",
    toast: "The server is still saving this deal. This device will confirm it; nothing is counted twice.",
  },
};

// After the server reports an attempt for this key is still running, read the
// ledger for its receipt at this pace, then hand the key to the outbox.
const RECEIPT_POLL_ATTEMPTS = 6;
const RECEIPT_POLL_INTERVAL_MS = 5_000;

type RpcError = { message?: string; code?: string; status?: number };

const SECTIONS: Array<{ key: DealSection; label: string }> = [
  { key: "client", label: "Client" },
  { key: "policy", label: "Policy & Product" },
  { key: "premium", label: "Premium" },
  { key: "evidence", label: "Evidence" },
  { key: "review", label: "Review" },
];

const EMPTY_FORM: DealForm = {
  clientFirstName: "",
  clientLastName: "",
  clientPhone: "",
  clientDob: "",
  carrierId: "",
  splitPartnerAgentId: "",
  splitSharePercent: "",
  splitUsePartnerPortal: false,
  product: "",
  policyNumber: "",
  policyNumberPending: false,
  applicationDate: "", // filled with the business day by emptyForm()
  effectiveDate: "",
  leadSource: "",
  policyStatus: "Issued, Not Paid",
  policyStatusSelected: false,
  premiumMode: "monthly",
  paymentMethod: "",
  draftDay: "",
  modalPremium: "",
  annualizedPaidPremium: "",
  annualizedCommissionablePremium: "",
  faceAmount: "",
  calculationNeedsReview: false,
  communityCaption: "",
  notes: "",
  replacesOldPolicy: false,
  clientEmail: "",
  replacedCompany: "",
  replacedPolicyNumber: "",
  beneficiaries: [],
};

const emptyForm = (today: string): DealForm => ({ ...EMPTY_FORM, applicationDate: today });

const MODE_FACTOR: Record<PremiumMode, number | null> = {
  annual: 1,
  semiannual: 2,
  quarterly: 4,
  monthly: 12,
  single_pay: 1,
  other: null,
};

function newIdempotencyKey() {
  return crypto.randomUUID();
}

type PolicyCheck = { state: "idle" | "checking" | "duplicate" | "shared" | "error"; message?: string };

// A recovered draft that already used the optional fields opens them, so nothing
// a person typed is hidden behind the fold.
function usesOptionalDetails(payload: Partial<DealForm> | null | undefined, today: string): boolean {
  if (!payload || typeof payload !== "object") return false;
  return Boolean(
    payload.effectiveDate ||
    payload.paymentMethod ||
    payload.draftDay ||
    payload.notes ||
    (payload.beneficiaries && payload.beneficiaries.length > 0) ||
    (payload.policyStatus && payload.policyStatus !== EMPTY_FORM.policyStatus) ||
    (payload.applicationDate && payload.applicationDate !== today),
  );
}

function safeNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatMoney(value: string | number): string {
  const amount = typeof value === "number" ? value : safeNumber(value);
  return amount.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

// PostgREST hands .ilike() straight through to SQL LIKE, so an unescaped % or
// _ typed into the client search stops being a substring match and starts
// matching everything. Escape the four metacharacters PostgREST honours (it
// rewrites * to % before SQL) so the box behaves the way a person expects.
function likeLiteral(term: string): string {
  return term.replace(/[\\%_*]/g, (character) => `\\${character}`);
}

// `status` is the HTTP status of the response. PostgREST turns a Postgres
// statement timeout into a 504 with an empty message, and that status is the
// only honest way to tell "the server never answered" from "the server said no".
function rpc<T>(name: string, args: Record<string, unknown>): Promise<{ data: T | null; error: RpcError | null; status?: number }> {
  return (supabase.rpc as unknown as (fn: string, values: Record<string, unknown>) => Promise<{ data: T | null; error: RpcError | null; status?: number }>)(name, args);
}

interface InitialDealClient {
  leadItem?: string;
  contactEmail?: string;
  state?: string;
  id?: string;
  firstName: string;
  lastName: string;
  phone: string;
  dob: string;
}

// Mark Sold on a client hands the pitch the agent already recorded (carrier,
// product, monthly price, policy number, face, start date) into the post so
// nothing is typed twice. Carrier arrives as a NAME because the CRM stores
// text; it is resolved against the live carriers list once that loads.
export interface InitialDealDetails {
  draftDay?: string;
  carrierName?: string | null;
  product?: string | null;
  policyNumber?: string | null;
  monthlyPremium?: number | string | null;
  faceAmount?: number | string | null;
  effectiveDate?: string | null;
  /** A lead type label from LEAD_TYPES ("Veteran", "FEX", "Mortgage"...). The Galaxy Dialer knows it from the line. */
  leadSource?: string | null;
}

export interface PostedDealReceipt {
  dealId: string;
  status: string;
  annualPaid: number;
  policyNumber: string;
}

export function SubmitDealDialog({ trigger, initialClient, initialDeal, title, description, onPosted, secondaryAction, autoOpen = false, onOpenChange }: {
  trigger?: ReactNode;
  initialClient?: InitialDealClient;
  initialDeal?: InitialDealDetails;
  title?: string;
  description?: string;
  onPosted?: (receipt: PostedDealReceipt) => void;
  secondaryAction?: { label: string; onClick: () => void };
  /** Open by itself once, as soon as it is drawn (Sold on the Galaxy Dialer goes straight into the post). */
  autoOpen?: boolean;
  /** Told whenever the form opens or closes, by any button. `saved`: a deal was posted (or stored to post) while it was open. */
  onOpenChange?: (open: boolean, how: { saved: boolean }) => void;
}) {
  const { user, isAdmin, isManager } = useAuth();
  const downline = useMyDownline();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const clientSection = useRef<HTMLElement>(null);
  const policySection = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  // The Phoenix business day, never the UTC one: after 5 PM in Arizona the UTC date
  // is already tomorrow, and evening sales were saved with tomorrow's date.
  const today = useBusinessToday();
  const [form, setForm] = useState<DealForm>(() => emptyForm(today));
  // A tab left open overnight moves an untouched sale date to the new day.
  const todayRef = useRef(today);
  useEffect(() => {
    const previous = todayRef.current;
    if (previous === today) return;
    todayRef.current = today;
    setForm((current) => (current.applicationDate === previous ? { ...current, applicationDate: today } : current));
  }, [today]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(newIdempotencyKey);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [clientMode, setClientMode] = useState<ClientMode>("new");
  const [clientSearch, setClientSearch] = useState("");
  const [clientQuery, setClientQuery] = useState("");
  const [linkedClient, setLinkedClient] = useState<ClientHit | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitSearch, setSplitSearch] = useState("");
  const [splitPartnerName, setSplitPartnerName] = useState("");
  const [shareMatch, setShareMatch] = useState<ShareMatch | null>(null);
  const [shareMatchDismissed, setShareMatchDismissed] = useState(false);
  const shareLookup = useRef(0);
  const autoPartner = useRef<string | null>(null);
  const [policyCheck, setPolicyCheck] = useState<PolicyCheck>({ state: "idle" });
  const policyLookup = useRef(0);
  useEffect(() => {
    policyLookup.current += 1;
    setPolicyCheck({ state: "idle" });
  }, [form.policyNumber, form.carrierId, selectedAgentId, open]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const [evidence, setEvidence] = useState<EvidenceRow[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [offlineReceipt, setOfflineReceipt] = useState<OfflineReceipt | null>(null);
  const [coverageHold, setCoverageHold] = useState<CoverageHold | null>(null);

  // One draft slot per client a dialog was opened for. A Resold dialog prefilled for one client
  // used to share the user's single slot, so it could recover another client's unfinished draft
  // and post that client's details while marking this one resold. Plain Post a Deal keeps the
  // shared slot it always had.
  const clientSlot = initialClient
    ? initialClient.leadItem || `${initialClient.firstName} ${initialClient.lastName}`.toLowerCase().replace(/[^a-z0-9]/g, "") || (initialClient.phone ?? "").replace(/\D/g, "")
    : "";
  const storageKey = user?.id ? `apex.native-deal-draft.${user.id}${clientSlot ? `.client.${clientSlot}` : ""}` : "";

  const carriers = useQuery({
    queryKey: ["native-deal-carriers"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("carriers" as never)
        .select("id, name")
        .eq("is_active", true)
        .order("name");
      if (error) throw error;
      return (data ?? []) as unknown as Array<{ id: string; name: string }>;
    },
    staleTime: 10 * 60_000,
  });

  useEffect(() => {
    const wanted = initialDeal?.carrierName?.trim().toLowerCase();
    if (!open || !wanted || form.carrierId || !carriers.data?.length) return;
    const list = carriers.data;
    const hit = list.find((c) => c.name.trim().toLowerCase() === wanted)
      ?? list.find((c) => c.name.toLowerCase().includes(wanted) || wanted.includes(c.name.toLowerCase()));
    if (hit) setForm((current) => (current.carrierId ? current : { ...current, carrierId: hit.id }));
  }, [open, initialDeal?.carrierName, form.carrierId, carriers.data]);

  const carrierName = carriers.data?.find(option => option.id === form.carrierId)?.name;
  const isEthos = carrierName?.trim().toLowerCase() === "ethos";
  const reportedStatus = isEthos && !form.policyStatusSelected && form.policyStatus === EMPTY_FORM.policyStatus
    ? "Pending" : form.policyStatus;
  const carrierBook = useQuery({
    queryKey: ["agent-carrier-book", selectedAgentId, user?.id],
    enabled: Boolean(open && user?.id && selectedAgentId && carrierName),
    staleTime: 120_000,
    queryFn: async () => {
      const { data, error } = await rpc<unknown>("agent_carrier_book", { p_agent_id: selectedAgentId });
      if (error) throw error;
      return parseFinancePolicyBook(data, selectedAgentId);
    },
  });
  const fullName = policyNameKey(form.clientFirstName + " " + form.clientLastName);
  const previousPolicies = carrierBook.data?.policies.filter(policy =>
    policy.client && form.clientFirstName.trim() && form.clientLastName.trim() &&
    policyNameKey(policy.client) === fullName &&
    policy.carrier.toLowerCase() === carrierName?.toLowerCase()
  ) ?? [];
  const carrierProducts = useQuery({
    queryKey: ["native-deal-carrier-products", form.carrierId],
    enabled: open && Boolean(form.carrierId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_carrier_products" as never)
        .select("product, deals_written")
        .eq("carrier_id", form.carrierId)
        .order("deals_written", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data ?? []) as unknown as Array<{ product: string; deals_written: number }>;
    },
    staleTime: 10 * 60_000,
  });

  // Existing Client mode reads the real client mirror. agentlink_clients is
  // role-scoped by RLS, so an agent only ever searches clients they can see.
  const clientHits = useQuery({
    queryKey: ["native-deal-client-search", user?.id, clientQuery],
    enabled: open && clientMode === "existing" && clientQuery.trim().length >= 2,
    queryFn: async () => {
      const term = likeLiteral(clientQuery.trim());
      const digits = clientQuery.replace(/\D/g, "");
      const filters = [`first_name.ilike.%${term}%`, `last_name.ilike.%${term}%`];
      if (digits.length >= 4) filters.push(`phone.ilike.%${digits}%`);
      const { data, error } = await supabase
        .from("agentlink_clients" as never)
        .select("id, first_name, last_name, phone, date_of_birth")
        .or(filters.join(","))
        .order("last_name")
        .limit(25);
      if (error) throw error;
      return (data ?? []) as unknown as ClientHit[];
    },
  });

  const ownAgent = useQuery({
    queryKey: ["native-deal-own-agent", user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      // agents carries no unique index on user_id. .maybeSingle() returns null
      // on a duplicated identity, which reads as "this person has no agent
      // record" and locks them out of posting — take the first row instead.
      const { data, error } = await supabase
        .from("agents")
        .select("id, display_name, manager_id")
        .eq("user_id", user!.id)
        .order("created_at")
        .limit(1);
      if (error) throw error;
      const row = (data ?? [])[0];
      if (!row) return null;
      return { id: row.id, displayName: row.display_name || "My agent record", managerId: row.manager_id } as AgentOption;
    },
  });

  // Sam removed Alyjah Rowland from the roster (roster_exclusions, "GHOST_336
  // sync artifact") and he must appear nowhere. The writing-agent picker
  // filtered on status <> 'terminated', and his row is 'inactive' — so the one
  // agent who is not supposed to exist was selectable as the writer of a new
  // deal. Read the canonical exclusion table rather than inventing a second
  // roster definition.
  const excludedAgentIds = useQuery({
    queryKey: ["roster-exclusions"],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("roster_exclusions" as never).select("agent_id");
      if (error) throw error;
      return new Set((data ?? []).map((row) => (row as unknown as { agent_id: string }).agent_id));
    },
  });

  const agentOptions = useQuery({
    queryKey: ["native-deal-agent-options", user?.id, isAdmin, isManager, downline.data?.join(",")],
    enabled: Boolean(user?.id) && (isAdmin || isManager) && (isAdmin || downline.isSuccess),
    queryFn: async () => {
      let query = supabase
        .from("agents")
        .select("id, display_name, manager_id")
        .neq("status", "terminated")
        .order("display_name")
        .limit(500);
      if (!isAdmin) query = query.in("id", downline.data ?? []);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: row.id,
        displayName: row.display_name || "Unnamed agent",
        managerId: row.manager_id,
      })) as AgentOption[];
    },
  });

  const availableAgents = useMemo(() => {
    const excluded = excludedAgentIds.data ?? new Set<string>();
    const base = (isAdmin || isManager)
      ? agentOptions.data ?? (ownAgent.data ? [ownAgent.data] : [])
      : ownAgent.data ? [ownAgent.data] : [];
    return base.filter((agent) => !excluded.has(agent.id));
  }, [agentOptions.data, excludedAgentIds.data, isAdmin, isManager, ownAgent.data]);

  const writingAgent = availableAgents.find((agent) => agent.id === selectedAgentId) ?? ownAgent.data ?? null;
  const splitPartners = useQuery({
    queryKey: ["deal-split-partners", user?.id, selectedAgentId, splitSearch.trim()],
    enabled: Boolean(open && splitOpen && selectedAgentId && splitSearch.trim().length >= 2 && !form.splitPartnerAgentId),
    queryFn: async () => {
      const { data, error } = await rpc<Array<{ agent_id: string; display_name: string }>>("deal_split_partner_candidates", {
        p_agent_id: selectedAgentId,
        p_search: splitSearch.trim(),
      });
      if (error) throw error;
      return data ?? [];
    },
  });

  const manager = useQuery({
    queryKey: ["native-deal-manager", writingAgent?.managerId],
    enabled: Boolean(writingAgent?.managerId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("agents")
        .select("display_name")
        .eq("id", writingAgent!.managerId!)
        .limit(1);
      if (error) throw error;
      return (data ?? [])[0]?.display_name || "Assigned manager";
    },
  });

  useEffect(() => {
    if (!selectedAgentId && ownAgent.data?.id) setSelectedAgentId(ownAgent.data.id);
  }, [ownAgent.data, selectedAgentId]);

  useEffect(() => {
    const timer = setTimeout(() => setClientQuery(clientSearch), 300);
    return () => clearTimeout(timer);
  }, [clientSearch]);

  useEffect(() => {
    if (!open || !user?.id || !storageKey) return;
    let active = true;
    const recover = async () => {
      setRecovering(true);
      const storedKey = localStorage.getItem(storageKey);
      if (!storedKey) {
        localStorage.setItem(storageKey, idempotencyKey);
        setRecovering(false);
        return;
      }
      setIdempotencyKey(storedKey);
      const { data } = await supabase
        .from("deal_drafts" as never)
        .select("id, current_section, payload")
        .eq("owner_user_id", user.id)
        .eq("idempotency_key", storedKey)
        .eq("status", "draft")
        .maybeSingle();
      if (!active) return;
      const draft = data as unknown as { id: string; current_section: DealSection; payload: Partial<DealForm> & { splitPartnerName?: string } } | null;
      if (draft) {
        setDraftId(draft.id);
        setForm((current) => ({ ...current, ...draft.payload,
          policyStatusSelected: draft.payload.policyStatusSelected ?? Boolean(draft.payload.policyStatus),
        }));
        if (usesOptionalDetails(draft.payload, todayRef.current)) setDetailsOpen(true);
        if (draft.payload.splitPartnerAgentId) {
          setSplitOpen(true);
          setSplitPartnerName(typeof draft.payload.splitPartnerName === "string" ? draft.payload.splitPartnerName : "");
        }
        const recoveredStep = Math.max(0, SECTIONS.findIndex((section) => section.key === draft.current_section));
        setStep(recoveredStep);
        setRecovered(true);
        const { data: rows } = await supabase
          .from("deal_attachments" as never)
          .select("id, draft_id, object_path, original_file_name, size_bytes, scan_status")
          .eq("draft_id", draft.id)
          .order("created_at");
        if (active) setEvidence((rows ?? []) as unknown as EvidenceRow[]);
        if (active && (rows ?? []).length > 0) setDetailsOpen(true);
      }
      setRecovering(false);
    };
    recover();
    return () => { active = false; };
  }, [idempotencyKey, open, storageKey, user?.id]);

  const factor = MODE_FACTOR[form.premiumMode];
  const calculatedAnnualPaid = factor === null ? safeNumber(form.annualizedPaidPremium) : safeNumber(form.modalPremium) * factor;
  const calculatedAlp = safeNumber(form.annualizedCommissionablePremium) || calculatedAnnualPaid;

  // Enough client data to recognize a sale another agent already posted. The
  // server makes the same match on Post, so this only shows it ahead of time.
  const shareProbe = useMemo(() => {
    if (!open || !selectedAgentId || !form.carrierId || !form.clientDob || !form.applicationDate
      || !form.clientFirstName.trim() || !form.clientLastName.trim() || form.clientPhone.replace(/\D/g, "").length < 10) return "";
    return JSON.stringify({
      carrierId: form.carrierId, clientDob: form.clientDob, applicationDate: form.applicationDate,
      clientFirstName: form.clientFirstName, clientLastName: form.clientLastName, clientPhone: form.clientPhone,
      policyNumber: normalizePolicyNumber(form.policyNumber),
      annualizedPaidPremium: calculatedAnnualPaid > 0 ? calculatedAnnualPaid.toFixed(2) : "",
    });
  }, [calculatedAnnualPaid, form.applicationDate, form.carrierId, form.clientDob, form.clientFirstName, form.clientLastName,
    form.clientPhone, form.policyNumber, open, selectedAgentId]);
  useEffect(() => {
    const lookup = ++shareLookup.current;
    if (!shareProbe) { setShareMatch(null); return; }
    const timer = setTimeout(() => {
      // Advisory only: a lookup that fails must never stand between an agent and Post.
      rpc<ShareMatch[]>("deal_share_lookup", { p_agent_id: selectedAgentId, p_payload: JSON.parse(shareProbe) })
        .then(({ data, error }) => {
          if (lookup !== shareLookup.current) return;
          const row = !error && Array.isArray(data) && data.length === 1 ? data[0] : null;
          setShareMatch(row?.writer_agent_id && row.writer_name ? row : null);
        })
        .catch(() => { if (lookup === shareLookup.current) setShareMatch(null); });
    }, 600);
    return () => clearTimeout(timer);
  }, [selectedAgentId, shareProbe]);
  // A match picks the partner for the agent, the same as ticking Comp split and
  // choosing them. A partner the agent picked by hand is never replaced.
  useEffect(() => {
    if (shareMatch && !shareMatchDismissed) {
      if (form.splitPartnerAgentId && form.splitPartnerAgentId !== autoPartner.current) return;
      autoPartner.current = shareMatch.writer_agent_id;
      setSplitOpen(true);
      setSplitPartnerName(shareMatch.writer_name);
      if (form.splitPartnerAgentId !== shareMatch.writer_agent_id) {
        setForm((current) => ({ ...current, splitPartnerAgentId: shareMatch.writer_agent_id }));
      }
    } else if (!shareMatch && autoPartner.current) {
      const picked = autoPartner.current;
      autoPartner.current = null;
      if (form.splitPartnerAgentId === picked) {
        setForm((current) => ({ ...current, splitPartnerAgentId: "" }));
        setSplitPartnerName("");
        if (!form.splitSharePercent) setSplitOpen(false);
      }
    }
  }, [form.splitPartnerAgentId, form.splitSharePercent, shareMatch, shareMatchDismissed]);
  const autoMatched = Boolean(shareMatch && form.splitPartnerAgentId === shareMatch.writer_agent_id);

  const update = <K extends keyof DealForm>(key: K, value: DealForm[K]) => {
    setPostError(null);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const addBeneficiary = () => {
    if (form.beneficiaries.length >= 10) return;
    update("beneficiaries", [...form.beneficiaries, { id: crypto.randomUUID(), firstName: "", lastName: "", relationship: "", allocationPct: "" }]);
  };

  const updateBeneficiary = (index: number, patch: Partial<BeneficiaryForm>) => {
    update("beneficiaries", form.beneficiaries.map((beneficiary, row) => row === index ? { ...beneficiary, ...patch } : beneficiary));
  };

  const removeBeneficiary = (index: number) => {
    update("beneficiaries", form.beneficiaries.filter((_, row) => row !== index));
  };

  const validateStep = (index: number): string | null => {
    if (index === 0) {
      if (!form.clientFirstName.trim() || !form.clientLastName.trim()) return "Client first and last name are required.";
      if (!cleanUsPhone(form.clientPhone)) return phoneProblem(form.clientPhone) ?? "Enter the client's 10-digit phone number.";
      if (!form.clientDob) return "Client date of birth is required.";
    }
    if (index === 1) {
      if (!selectedAgentId) return "A writing agent must be linked before the deal can be saved.";
      if (!form.carrierId || !form.product.trim()) return "Carrier and product are required.";
      if (!form.applicationDate) return "Application date is required.";
      if (!normalizePolicyNumber(form.policyNumber)) return "Enter the application or policy number from the carrier. A deal cannot be posted without one.";
      if (splitOpen && !form.splitPartnerAgentId) return "Select the agent you split this deal with.";
      if (splitOpen && form.splitSharePercent && (!/^\d{1,2}(\.\d{1,2})?$/.test(form.splitSharePercent) ||
        Number(form.splitSharePercent) < 0.01 || Number(form.splitSharePercent) > 99.99)) {
        return "Enter your agreed production share between 0.01% and 99.99%.";
      }
      const policyError = carrierPolicyNumberError(form.policyNumber, carrierName);
      if (policyError) return policyError;
    }
    if (index === 2) {
      if (!form.leadSource.trim()) return "Tap the lead type: POS, Veteran, FEX, Mortgage, Aged, Referral or Other.";
      if (form.leadSource === "POS" && (form.clientEmail ?? "").trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test((form.clientEmail ?? "").trim())) return "Check the client’s email, or clear it.";
      if (safeNumber(form.modalPremium) <= 0) return "Modal premium must be greater than zero.";
      if (calculatedAnnualPaid <= 0) return "Annualized paid premium must be greater than zero.";
      if (calculatedAlp <= 0) return "Annualized commissionable premium must be greater than zero.";
      if (safeNumber(form.faceAmount) <= 0) return "Face amount must be greater than zero.";
      if (form.premiumMode !== "single_pay" && premiumCoversFace(calculatedAnnualPaid, safeNumber(form.faceAmount))) return PREMIUM_VS_FACE_ERROR;
      if (form.draftDay && (!/^\d{1,2}$/.test(form.draftDay) || Number(form.draftDay) < 1 || Number(form.draftDay) > 28)) return "Draft day must be between 1 and 28.";
      for (const beneficiary of form.beneficiaries) {
        if (!beneficiary.firstName.trim() || !beneficiary.lastName.trim()) return "Every beneficiary needs a first and last name.";
        if (beneficiary.allocationPct && (safeNumber(beneficiary.allocationPct) < 0 || safeNumber(beneficiary.allocationPct) > 100)) return "Beneficiary allocation must be between 0 and 100%.";
      }
    }
    if (index === 3 && evidence.length === 0) return "Upload the policy image or supporting document before review.";
    return null;
  };

  const payload = useMemo(() => ({
    ...form,
    policyStatus: reportedStatus,
    splitPartnerName,
    pipelineClientId: linkedClient?.id ?? initialClient?.id,
    policyNumber: normalizePolicyNumber(form.policyNumber),
    // Posting without a number ended on 2026-12-08. A draft saved before then may still carry the flag.
    policyNumberPending: false,
    // Only a POS sale with a client email asks for the cash-out steps email.
    replacesOldPolicy: form.leadSource === "POS" && (form.clientEmail ?? "").trim() !== "",
    clientEmail: form.leadSource === "POS" ? (form.clientEmail ?? "").trim() : "",
    replacedCompany: form.leadSource === "POS" ? (form.replacedCompany ?? "").trim() : "",
    replacedPolicyNumber: form.leadSource === "POS" ? (form.replacedPolicyNumber ?? "").trim() : "",
    annualizedPaidPremium: calculatedAnnualPaid.toFixed(2),
    annualizedCommissionablePremium: calculatedAlp.toFixed(2),
    calculationNeedsReview: form.calculationNeedsReview || form.premiumMode === "single_pay" || form.premiumMode === "other" || evidence.some((file) => file.scan_status !== "clean"),
  }), [calculatedAlp, calculatedAnnualPaid, evidence, form, initialClient?.id, linkedClient?.id, reportedStatus, splitPartnerName]);

  const saveSection = async (
    section: DealSection,
    showError = false,
  ): Promise<{ draftId: string | null; error: RpcError | null }> => {
    const { data, error } = await rpc<{ draftId?: string }>("save_apex_deal_draft", {
      p_idempotency_key: idempotencyKey,
      p_section: section,
      p_payload: payload,
    });
    if (error) {
      if (showError) toast.error(error.message || "The draft could not be saved.");
      return { draftId: null, error };
    }
    const savedDraftId = data?.draftId ?? draftId;
    if (savedDraftId) setDraftId(savedDraftId);
    if (storageKey) localStorage.setItem(storageKey, idempotencyKey);
    return { draftId: savedDraftId ?? null, error: null };
  };

  // The duplicate check runs the moment the agent leaves the policy-number field,
  // so a number already on a deal is called out under the field instead of
  // surfacing as a 23505 after Post. It asks about the normalized string, because
  // that is what submit_apex_deal stores, and the server still refuses the
  // duplicate on its own.
  const checkPolicyNumber = async () => {
    const lookup = ++policyLookup.current;
    const policyNumber = normalizePolicyNumber(form.policyNumber);
    if (!policyNumber || !form.carrierId || !selectedAgentId) { setPolicyCheck({ state: "idle" }); return; }
    const formatError = carrierPolicyNumberError(policyNumber, carrierName);
    if (formatError) { setPolicyCheck({ state: "error", message: formatError }); return; }
    setPolicyCheck({ state: "checking" });
    const { count, error } = await supabase
      .from("deals")
      .select("id", { count: "exact", head: true })
      .eq("carrier_id", form.carrierId)
      .eq("agent_id", selectedAgentId)
      .ilike("policy_number", likeLiteral(policyNumber));
    if (lookup !== policyLookup.current) return;
    if (error) { setPolicyCheck({ state: "error", message: `The duplicate check could not run: ${error.message}` }); return; }
    if ((count ?? 0) > 0) {
      setPolicyCheck({ state: "duplicate", message: `${policyNumber} is already on this agent’s book. You can still add split credit to the existing deal.` });
      return;
    }
    // The hint is advisory. An unavailable lookup must never prevent a real post.
    const unavailable = () => {
      if (lookup === policyLookup.current) {
        setPolicyCheck({ state: "error", message: "The shared-policy check is unavailable. You can still post this deal." });
      }
    };
    try {
      const hint = await rpc<boolean>("deal_policy_split_hint", {
        p_agent_id: selectedAgentId, p_carrier_id: form.carrierId, p_policy_number: policyNumber,
      });
      if (hint?.error) unavailable();
      else if (lookup === policyLookup.current) {
        setPolicyCheck(hint?.data === true
          ? { state: "shared", message: "Another agent already posted this policy number." }
          : { state: "idle" });
      }
    } catch {
      unavailable();
    }
  };

  // What still blocks Post, in the order the form asks for it. Shown live in the
  // footer so the agent never has to hunt for the field a toast named.
  const missing = useMemo(() => {
    const out: string[] = [];
    if (!form.clientFirstName.trim()) out.push("first name");
    if (!form.clientLastName.trim()) out.push("last name");
    if (!cleanUsPhone(form.clientPhone)) out.push("phone");
    if (!form.clientDob) out.push("date of birth");
    if (!form.carrierId) out.push("carrier");
    if (!form.product.trim()) out.push("product");
    if (safeNumber(form.modalPremium) <= 0) out.push("premium");
    if (factor === null && safeNumber(form.annualizedPaidPremium) <= 0) out.push("annual paid premium");
    if (safeNumber(form.faceAmount) <= 0) out.push("face amount");
    if (!normalizePolicyNumber(form.policyNumber)) out.push("policy number");
    if (!form.leadSource.trim()) out.push("lead type");
    return out;
  }, [factor, form]);

  const uploadEvidence = async (file: File | undefined) => {
    if (!file || !user?.id) return;
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    if (!allowed.includes(file.type)) { toast.error("Upload a JPG, PNG, WebP, or PDF file."); return; }
    if (file.size > 10 * 1024 * 1024) { toast.error("Evidence must be 10 MB or smaller."); return; }

    setUploading(true);
    const saveResult = draftId
      ? { draftId, error: null }
      : await saveSection("evidence", true);
    const savedDraftId = saveResult.draftId;
    if (!savedDraftId) { setUploading(false); return; }
    const extension = file.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    const objectPath = `${user.id}/${idempotencyKey}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage
      .from("apex-deal-evidence")
      .upload(objectPath, file, { contentType: file.type, upsert: false });
    if (uploadError) {
      toast.error(`Evidence was not uploaded: ${uploadError.message}`);
      setUploading(false);
      return;
    }
    const { data, error } = await supabase
      .from("deal_attachments" as never)
      .insert({
        draft_id: savedDraftId,
        owner_user_id: user.id,
        object_path: objectPath,
        original_file_name: file.name.slice(0, 240),
        mime_type: file.type,
        size_bytes: file.size,
        scan_status: "pending",
      } as never)
      .select("id, draft_id, object_path, original_file_name, size_bytes, scan_status")
      .single();
    if (error) {
      await supabase.storage.from("apex-deal-evidence").remove([objectPath]);
      toast.error(`Evidence metadata was not saved: ${error.message}`);
    } else {
      setEvidence((current) => [...current, data as unknown as EvidenceRow]);
      toast.success("Evidence saved privately and queued for review.");
      if (fileInput.current) fileInput.current.value = "";
    }
    setUploading(false);
  };

  // One receipt, one place. The live RPC answer and a receipt recovered from the
  // ledger both end here, so the celebration, the caller's callback and the cache
  // refresh cannot drift apart.
  const finishWithReceipt = (data: { dealId: string; status?: string; downstreamState?: string; correlationId?: string; coverageMatches?: number; pipelineLinked?: boolean; compSplit?: boolean; partnerInitiated?: boolean; sharePending?: boolean; autoShared?: boolean; sharedWith?: string; yourSharePercent?: number | string | null; replayed?: boolean }) => {
    const nextReceipt = {
      dealId: data.dealId,
      status: data.status || "submitted",
      downstreamState: data.downstreamState || "queued",
      correlationId: data.correlationId || "recorded",
      coverageMatches: Number.isSafeInteger(data.coverageMatches) && (data.coverageMatches ?? 0) > 0 ? data.coverageMatches : undefined,
      pipelineLinked: data.pipelineLinked,
      compSplit: data.compSplit || data.status === "shared_recorded",
      partnerInitiated: data.partnerInitiated,
      sharePending: data.sharePending,
      autoShared: data.autoShared === true,
      sharedWith: typeof data.sharedWith === "string" ? data.sharedWith : undefined,
      yourSharePercent: data.yourSharePercent != null && Number.isFinite(Number(data.yourSharePercent)) ? Number(data.yourSharePercent) : undefined,
    };
    setReceipt(nextReceipt);
    setCoverageHold(null);
    if (user?.id) announcePostedDealReceipt(user.id, data);
    onPosted?.({
      dealId: data.dealId,
      status: nextReceipt.status,
      annualPaid: calculatedAnnualPaid,
      policyNumber: normalizePolicyNumber(form.policyNumber),
    });
    if (storageKey) localStorage.removeItem(storageKey);
    // One receipt refreshes every view of this same deal immediately. Realtime
    // remains the cross-device safety net; this closes the same-tab delay.
    invalidateOperationalTruth(queryClient);
    void queryClient.invalidateQueries({ queryKey: [COVERAGE_REVIEW_QUERY_KEY, user?.id] });
    if (nextReceipt.compSplit) {
      toast.success("Shared deal saved on the original policy.");
    } else if (data.status === "already_recorded") {
      toast.info("That carrier, policy number, and writing NPN are already recorded. Nothing was posted twice.");
    } else {
      toast.success("Deal saved. Delivery is queued independently.");
    }
  };

  // The server answered that ANOTHER attempt for this same key is still running
  // (2026-11-27: concurrent retries of one submission convoyed on its idempotency
  // lock and each died at the 8s statement timeout). Never re-call the RPC here;
  // read the ledger for the receipt that attempt will leave.
  const awaitReceiptByKey = async (): Promise<{ dealId: string; status: string; compSplit?: boolean } | null> => {
    if (!user?.id) return null;
    for (let attempt = 0; attempt < RECEIPT_POLL_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_INTERVAL_MS));
      const { data: rows, error } = await supabase
        .from("deals")
        .select("id, status")
        .eq("idempotency_key", idempotencyKey)
        .eq("submitted_by_user_id", user.id)
        .limit(1);
      if (error) continue;
      const row = (rows ?? [])[0];
      if (row?.id) return { dealId: row.id, status: row.status ?? "submitted", compSplit: Boolean(form.splitPartnerAgentId) };
      const { data: draft } = await supabase
        .from("deal_drafts" as never)
        .select("deal_id")
        .eq("idempotency_key", idempotencyKey)
        .eq("owner_user_id", user.id)
        .eq("status", "submitted")
        .maybeSingle();
      const shared = draft as { deal_id: string | null } | null;
      if (shared?.deal_id) return { dealId: shared.deal_id, status: "shared_recorded" };
    }
    return null;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPostError(null);
    // 2026-08-19 (Sam, exact Agent Cloud Post-a-Deal): single page, and evidence
    // is OPTIONAL there — validate only client / policy / premium (0,1,2), never
    // the evidence step. submit_apex_deal already accepts a deal with no files.
    for (let index = 0; index < 3; index += 1) {
      const validation = validateStep(index);
      if (validation) { toast.error(validation); return; }
    }
    // A second Post for the same key while the first is still out (double tap,
    // or the outbox flushing it) is the convoy in miniature. One at a time.
    if (user?.id && isInFlight(user.id, idempotencyKey)) {
      toast.info("This deal is already being saved. Give it a moment.");
      return;
    }
    const release = user?.id ? markInFlight(user.id, idempotencyKey) : () => {};
    setSaving(true);
    try {
      const queuedArgs = {
        p_idempotency_key: idempotencyKey,
        p_payload: payload,
        p_agent_id: selectedAgentId || null,
      };
      const queueCurrentDeal = (reason: OfflineReason): boolean => {
        if (!user?.id) return false;
        const clientName = `${form.clientFirstName} ${form.clientLastName}`.trim();
        const policyNumber = normalizePolicyNumber(form.policyNumber);
        const label = `${clientName} · ${policyNumber || "Policy number pending"}`;
        // Offline: send the moment the connection returns. Otherwise the server
        // may still be chewing on the attempt that just failed, so the outbox
        // waits before it asks again instead of joining the queue behind it.
        const firstAttemptAt = reason === "offline"
          ? null
          : Date.now() + (reason === "still_saving" ? IN_PROGRESS_RETRY_MS : FIRST_RETRY_DELAY_MS);
        const queued = enqueue({
          ownerUserId: user.id,
          kind: "submit_apex_deal",
          idempotencyKey,
          args: queuedArgs,
          label,
          firstAttemptAt,
        });
        if (queued.ok === false) {
          const message = queued.reason === "queue-full"
            ? "This device already has 50 deals waiting to sync. Reconnect before posting another."
            : "This deal could not be stored safely on this device. Keep the form open and reconnect.";
          toast.error(message);
          return false;
        }
        setOfflineReceipt({ localId: queued.entry.id, label, reason });
        if (storageKey) localStorage.removeItem(storageKey);
        toast.info(OFFLINE_REASON_COPY[reason].toast);
        return true;
      };
      // "Waiting for internet" on a connected laptop is a lie that sends people
      // back to re-post. Name the real reason.
      const transportReason = (): OfflineReason => (isOffline() ? "offline" : "server_busy");

      if (isOffline()) {
        queueCurrentDeal("offline");
        return;
      }

      const saved = await saveSection("review");
      if (!saved.draftId) {
        if (saved.error && isTransportError(saved.error)) queueCurrentDeal(transportReason());
        else toast.error(saved.error?.message || "The draft could not be saved.");
        return;
      }
      const response = await rpc<{
        dealId?: string;
        status?: string;
        dealStatus?: string;
        downstreamState?: string;
        correlationId?: string;
        replayed?: boolean;
        compSplit?: boolean;
        partnerInitiated?: boolean;
        sharePending?: boolean;
        autoShared?: boolean;
        sharedWith?: string;
        yourSharePercent?: number | string | null;
        ok?: boolean;
        reviewId?: string;
        reviewVersion?: number;
        matchCount?: number;
        coverageMatches?: number;
        pipelineLinked?: boolean;
        idempotencyKey?: string;
      }>("submit_apex_deal", queuedArgs);
      const data = response.data;
      const error: RpcError | null = response.error ? { ...response.error, status: response.error.status ?? response.status } : null;
      if (!error) {
        try {
          const held = readCoverageHold(data);
          if (held) {
            setCoverageHold(held);
            void queryClient.invalidateQueries({ queryKey: [COVERAGE_REVIEW_QUERY_KEY, user?.id] });
            toast.info(held.status === "review_rejected" ? "This draft needs changes after coverage review. No deal was posted." : "Draft saved for coverage review. No deal was posted.");
            return;
          }
        } catch {
          toast.error("The review response could not be verified. Keep this draft and retry.");
          return;
        }
        if (data && data.ok === false && data.status === "in_progress") {
          toast.info("The server is still saving this deal from an earlier attempt. Checking for its receipt…");
          const recovered = await awaitReceiptByKey();
          if (recovered) {
            finishWithReceipt({
              ...recovered,
              downstreamState: recovered.status === "shared_recorded" ? "shared_deal_linked" : "queued",
              correlationId: "recovered",
            });
            return;
          }
          queueCurrentDeal("still_saving");
          return;
        }
      }
      if (error || !data?.dealId) {
        if (error && isTransportError(error)) queueCurrentDeal(transportReason());
        else {
          const message = error?.message || "The deal could not be submitted. Your draft remains saved.";
          if (!splitOpen && message.toLowerCase().includes("belongs to an active agent")) {
            ++policyLookup.current;
            setPolicyCheck({ state: "shared", message: "This client or policy is already on another active agent’s book." });
            setPostError("Your draft is saved. No deal was posted. If this is new coverage (not a shared sale), have Support Desk review the existing policy before retrying.");
            requestAnimationFrame(() => document.getElementById("deal-split-guidance")?.focus());
          } else {
            if (message.toLowerCase().includes("different agent than the one you selected")) {
              update("splitPartnerAgentId", "");
              setSplitPartnerName("");
              setSplitSearch("");
              requestAnimationFrame(() => document.getElementById("deal-split-partner")?.focus());
            }
            setPostError(message);
            toast.error(message);
          }
        }
        return;
      }
      finishWithReceipt({ ...data, dealId: data.dealId });
    } finally {
      release();
      setSaving(false);
    }
  };

  const resetAfterClose = () => {
    if (!receipt && !offlineReceipt) return;
    setSplitOpen(false);
    setSplitSearch("");
    setSplitPartnerName("");
    setShareMatch(null);
    setShareMatchDismissed(false);
    autoPartner.current = null;
    setForm(emptyForm(today));
    setStep(0);
    setDraftId(null);
    setEvidence([]);
    setReceipt(null);
    setOfflineReceipt(null);
    setCoverageHold(null);
    setRecovered(false);
    setPolicyCheck({ state: "idle" });
    setDetailsOpen(false);
    setLinkedClient(null);
    setClientMode("new");
    setClientSearch("");
    setClientQuery("");
    const nextKey = newIdempotencyKey();
    setIdempotencyKey(nextKey);
    if (storageKey) localStorage.setItem(storageKey, nextKey);
  };

  const linkClient = (hit: ClientHit) => {
    setLinkedClient(hit);
    setForm((current) => ({
      ...current,
      clientFirstName: hit.first_name ?? "",
      clientLastName: hit.last_name ?? "",
      clientPhone: hit.phone ?? "",
      clientDob: hit.date_of_birth ?? "",
    }));
    // Never invent the missing half of a record — say it is missing and make
    // the agent supply it, because DOB is required by the server.
    if (!hit.date_of_birth) toast.warning("That client has no date of birth on file — add it below before posting.");
  };

  const handleOpenChange = (next: boolean) => {
    if (next && (initialClient || initialDeal) && !draftId) {
      const money = (value: number | string | null | undefined) =>
        value != null && Number(value) > 0 ? String(value) : "";
      setForm((current) => ({
        ...current,
        clientFirstName: current.clientFirstName || initialClient?.firstName || "",
        clientLastName: current.clientLastName || initialClient?.lastName || "",
        clientPhone: current.clientPhone || initialClient?.phone || "",
        clientDob: current.clientDob || initialClient?.dob || "",
        product: current.product || initialDeal?.product || "",
        draftDay: current.draftDay || initialDeal?.draftDay || "",
        policyNumber: current.policyNumber || initialDeal?.policyNumber || "",
        modalPremium: current.modalPremium || money(initialDeal?.monthlyPremium),
        premiumMode: current.modalPremium || !money(initialDeal?.monthlyPremium) ? current.premiumMode : "monthly",
        faceAmount: current.faceAmount || money(initialDeal?.faceAmount),
        effectiveDate: current.effectiveDate || initialDeal?.effectiveDate || "",
        leadSource: current.leadSource || (LEAD_TYPES.some((t) => t.label === initialDeal?.leadSource) ? initialDeal?.leadSource ?? "" : ""),
      }));
      if (initialDeal?.effectiveDate || initialDeal?.draftDay) setDetailsOpen(true);
    }
    setOpen(next);
    if (!next) resetAfterClose();
  };
  // Several buttons close the form with setOpen(false) directly, so open and close are reported from here.
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const savedThisOpen = useRef(false);
  useEffect(() => { if (receipt || offlineReceipt) savedThisOpen.current = true; }, [receipt, offlineReceipt]);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    const saved = !open && savedThisOpen.current;
    if (open) savedThisOpen.current = false;
    onOpenChangeRef.current?.(open, { saved });
  }, [open]);
  const handleOpenChangeRef = useRef(handleOpenChange);
  handleOpenChangeRef.current = handleOpenChange;
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!autoOpen || autoOpened.current) return;
    autoOpened.current = true;
    handleOpenChangeRef.current(true);
  }, [autoOpen]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <WinActionButton kind="deal" />
        )}
      </DialogTrigger>
      <DialogContent className="win-dialog win-dialog-deal flex max-h-[96dvh] w-[calc(100vw-1rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:w-full sm:p-0">
        <DialogHeader className="win-dialog-header" style={{ "--production-art": 'url("/img/recruiting-reference-background.webp")' } as React.CSSProperties}>
          <DialogTitle>{receipt ? "Deal saved" : offlineReceipt ? OFFLINE_REASON_COPY[offlineReceipt.reason].dialogTitle : title ?? "Post a Deal"}</DialogTitle>
          <DialogDescription>
            {receipt
              ? receipt.compSplit
                ? receipt.status === "shared_recorded"
                  ? "Your post is linked to your partner’s original deal. The policy counts once."
                  : "Your split partner and you share this policy."
                : "The deal is durable. Integration delivery continues independently."
              : offlineReceipt
                ? OFFLINE_REASON_COPY[offlineReceipt.reason].description
              : description ?? "Enter the client and policy details to post production."}
          </DialogDescription>
          {secondaryAction && !receipt && !offlineReceipt && (
            <button
              type="button"
              className="mt-1 w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={() => { secondaryAction.onClick(); setOpen(false); }}
            >
              {secondaryAction.label}
            </button>
          )}
          {!receipt && !offlineReceipt && (
            <nav aria-label="Deal form sections" className="win-form-nav">
              <button type="button" onClick={() => clientSection.current?.focus()} data-complete={!validateStep(0)}>
                {validateStep(0) ? <UserCheck aria-hidden /> : <CheckCircle2 aria-hidden />} Client
              </button>
              <button type="button" onClick={() => policySection.current?.focus()} data-complete={!validateStep(1) && !validateStep(2)}>
                <FileCheck2 aria-hidden /> Policy
              </button>
            </nav>
          )}
        </DialogHeader>
        <TeamLookupError className="mx-5 mt-3 w-auto" />

        {receipt ? (
          <div className="overflow-y-auto px-5 py-8">
            <div className="mx-auto max-w-lg rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-5">
              <CheckCircle2 className="mb-3 h-8 w-8 text-emerald-500" />
              <h3 className="text-lg font-semibold">Safely submitted</h3>
              {receipt.partnerInitiated && receipt.sharePending && <p className="mt-2 text-sm">
                Your production share is pending until the writing agent confirms it in Book of Business.
              </p>}
              {receipt.autoShared && <p className="mt-2 text-sm">
                Shared with {receipt.sharedWith || "the writing agent"}{receipt.yourSharePercent != null ? `. Your production share is ${receipt.yourSharePercent}%` : ""}. The writing agent can adjust the split in Book of Business.
              </p>}
              {receipt.coverageMatches && <aside role="status" className="mt-4 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                <p className="font-semibold">{receipt.coverageMatches} possible {receipt.coverageMatches === 1 ? "coverage overlap" : "coverage overlaps"}</p>
                <p className="mt-1">Your deal is posted. A reviewer has been assigned to check the existing coverage.</p>
                <Link to="/dashboard/production#coverage-reviews" className="mt-2 inline-block font-semibold underline" onClick={() => setOpen(false)}>Open coverage reviews</Link>
              </aside>}
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <ReviewItem label="Deal ID" value={receipt.dealId} />
                <ReviewItem label="Submission status" value={receipt.status.replaceAll("_", " ")} />
                <ReviewItem label="Delivery" value={receipt.downstreamState} />
                {receipt.pipelineLinked !== undefined && <ReviewItem label="Pipeline client" value={receipt.pipelineLinked ? "Linked" : "Link needs review"} />}
                <ReviewItem label="Correlation" value={receipt.correlationId} />
              </dl>
              {isEthos && <EthosPolicyReview key={receipt.dealId} dealId={receipt.dealId} />}
              {receipt.status !== "shared_recorded" && <DealReferralRows key={`ref-${receipt.dealId}`} dealId={receipt.dealId} />}
              <div className="mt-5 grid gap-2 sm:grid-cols-2">
                <Button asChild className="h-11 sm:h-10">
                  <Link to={`/dashboard/production?deal=${encodeURIComponent(receipt.status === "shared_recorded" ? "shared-deal:" + receipt.dealId : receipt.dealId)}`} onClick={() => setOpen(false)}>
                    {receipt.status === "shared_recorded" ? "View production" : "View deal"}
                  </Link>
                </Button>
                <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={resetAfterClose}>
                  Post another deal
                </Button>
              </div>
            </div>
          </div>
        ) : offlineReceipt ? (
          <div className="overflow-y-auto px-5 py-8">
            <div className="mx-auto max-w-lg rounded-lg border border-amber-500/30 bg-amber-500/5 p-5">
              {offlineReceipt.reason === "offline"
                ? <WifiOff className="mb-3 h-8 w-8 text-amber-500" />
                : <Clock3 className="mb-3 h-8 w-8 text-amber-500" />}
              <h3 className="text-lg font-semibold">{OFFLINE_REASON_COPY[offlineReceipt.reason].title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                {OFFLINE_REASON_COPY[offlineReceipt.reason].body}
              </p>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <ReviewItem label="Pending deal" value={offlineReceipt.label} />
                <ReviewItem label="Sync status" value={OFFLINE_REASON_COPY[offlineReceipt.reason].syncStatus} />
                <ReviewItem label="Protection" value="Duplicate-safe retry" />
                <ReviewItem label="Local receipt" value={offlineReceipt.localId} />
              </dl>
              <Button type="button" className="mt-5 h-11 w-full gap-2 sm:h-10" onClick={() => setOpen(false)}>
                <Clock3 className="h-4 w-4" /> Done — sync in background
              </Button>
            </div>
          </div>
        ) : (
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
            {coverageHold && <aside role="status" className="mx-5 mt-4 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
              <h3 className="font-semibold">{coverageHold.status === "review_rejected" ? "Coverage review did not approve this older draft" : "Older draft awaiting coverage review"}</h3>
              <p className="mt-1">The saved draft matches an existing insured by date of birth and name or phone with the same carrier. A manager must verify the coverage and document the reason for another policy. A different card or policy number does not clear this review.</p>
              <p className="mt-2 font-medium">No new deal has been posted or counted as production.</p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Link to={`/dashboard/production?review=${encodeURIComponent(coverageHold.reviewId)}`} className="font-semibold underline" onClick={() => setOpen(false)}>Open coverage review</Link>
                <Button type="button" size="sm" variant="outline" disabled={saving || uploading} onClick={() => {
                  const nextKey = newIdempotencyKey();
                  setIdempotencyKey(nextKey); setDraftId(null); setEvidence([]); setCoverageHold(null);
                  if (storageKey) localStorage.setItem(storageKey, nextKey);
                }}>Start a corrected draft</Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Approval applies only to the exact reviewed draft. Changes are checked again before posting.</p>
            </aside>}
            {/* relative: keeps the dropdowns' hidden native selects inside this scroll area, so the form cannot be pushed off screen */}
            <div className="relative min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
              {user?.id && !initialClient && !initialDeal && ownAgent.data?.id === selectedAgentId && <PendingSharedDeals userId={user.id} onPosted={() => setOpen(false)} />}
              {recovering && <p className="text-sm text-muted-foreground">Recovering saved draft…</p>}
              {recovered && !recovering && (
                <div className="rounded-md border border-info/30 bg-info/5 px-3 py-2 text-sm text-info dark:text-info">
                  Your last saved draft was recovered.
                </div>
              )}

              {(isAdmin || isManager) && availableAgents.length > 1 ? (
                <div className="grid gap-3 rounded-lg border border-border bg-muted/20 p-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="deal-writing-agent">Writing agent</Label>
                    <Select value={selectedAgentId} onValueChange={setSelectedAgentId}>
                      <SelectTrigger id="deal-writing-agent" className="h-11 sm:h-10"><SelectValue placeholder="Select writing agent" /></SelectTrigger>
                      <SelectContent>{availableAgents.map((agent) => <SelectItem key={agent.id} value={agent.id}>{agent.displayName}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <ReviewItem label="Manager / upline" value={writingAgent?.managerId ? manager.data || "Loading assigned manager…" : "No manager assigned"} />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Posting as <span className="font-medium text-foreground">{writingAgent?.displayName || "Linking account…"}</span>
                  {writingAgent?.managerId ? <> · manager: {manager.data || "Loading assigned manager…"}</> : null}
                </p>
              )}

              <Section sectionRef={clientSection}
                title="Who you sold to"
                description="Kept private. Client details never appear in community posts."
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-9"
                    onClick={() => {
                      const mode: ClientMode = clientMode === "new" ? "existing" : "new";
                      setClientMode(mode);
                      if (mode === "new") {
                        setLinkedClient(null);
                        setClientSearch("");
                        setClientQuery("");
                      }
                    }}
                  >
                    {clientMode === "new" ? "Find an existing client" : "Enter a new client"}
                  </Button>
                }
              >
                  {clientMode === "existing" && (
                    <div className="mb-4 space-y-2">
                      <Label htmlFor="deal-client-search">Find the client</Label>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          id="deal-client-search"
                          value={clientSearch}
                          onChange={(event) => setClientSearch(event.target.value)}
                          placeholder="Search by name or phone…"
                          className="h-11 pl-9 sm:h-10"
                          autoComplete="off"
                        />
                      </div>
                      {clientQuery.trim().length >= 2 && (
                        <div className="max-h-52 overflow-y-auto rounded-md border border-border">
                          {clientHits.isLoading && <p className="px-3 py-3 text-sm text-muted-foreground">Searching…</p>}
                          {!clientHits.isLoading && (clientHits.data ?? []).length === 0 && (
                            <p className="px-3 py-3 text-sm text-muted-foreground">
                              No client on file matches “{clientQuery.trim()}”. Switch to New Client to enter them by hand.
                            </p>
                          )}
                          {(clientHits.data ?? []).map((hit) => (
                            <button
                              key={hit.id}
                              type="button"
                              onClick={() => linkClient(hit)}
                              className="flex min-h-11 w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-left text-sm last:border-b-0 hover:bg-muted/40"
                            >
                              <span className="min-w-0 truncate font-medium">{hit.first_name} {hit.last_name}</span>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {hit.phone || "no phone on file"} · {hit.date_of_birth || "no DOB on file"}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {linkedClient && (
                        <p className="flex items-center gap-2 text-sm text-success">
                          <UserCheck className="h-4 w-4" /> Linked {linkedClient.first_name} {linkedClient.last_name}. Confirm the details below.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="First name" id="deal-first-name" value={form.clientFirstName} onChange={(value) => update("clientFirstName", value)} autoComplete="given-name" />
                    <Field label="Last name" id="deal-last-name" value={form.clientLastName} onChange={(value) => update("clientLastName", value)} autoComplete="family-name" />
                    <Field label="Phone number" id="deal-phone" value={form.clientPhone} onChange={(value) => update("clientPhone", value)} type="tel" autoComplete="tel" placeholder="(XXX) XXX-XXXX" />
                    <Field label="Date of birth" id="deal-dob" value={form.clientDob} onChange={(value) => update("clientDob", value)} type="date" hint={birthDateHint(form.clientDob, today)} />
                    {/* Contact email is separate from the optional POS replacement sender. */}
                    {initialClient?.contactEmail && !linkedClient && <label className="text-sm">Contact email
                      <Input type="email" value={initialClient.contactEmail} readOnly autoComplete="off" />
                    </label>}
                    {initialClient?.state && !linkedClient && <label className="text-sm">Client state
                      <Input value={initialClient.state} readOnly />
                    </label>}
                  </div>
                </Section>

              <Section sectionRef={policySection} title="What you sold" description="Enter the carrier, coverage and premium from the application.">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="deal-carrier">Carrier</Label>
                    <Select value={form.carrierId} onValueChange={(value) => update("carrierId", value)}>
                      <SelectTrigger id="deal-carrier" className="h-11 sm:h-10"><SelectValue placeholder="Select carrier…" /></SelectTrigger>
                      <SelectContent>{(carriers.data ?? []).map((carrier) => <SelectItem key={carrier.id} value={carrier.id}>{carrier.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Field label="Product sold" id="deal-product" value={form.product} onChange={(value) => update("product", value)} placeholder="Select product…" list="deal-product-options" />
                    <datalist id="deal-product-options">
                      {(carrierProducts.data ?? []).map((row) => <option key={row.product} value={row.product} />)}
                    </datalist>
                  </div>
                  <Field label={form.premiumMode === "monthly" ? "Monthly premium" : "Premium (per payment)"} id="deal-modal-premium" value={form.modalPremium} onChange={(value) => update("modalPremium", value)} type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="e.g., 99.99" />
                  <div className="space-y-1.5">
                    <Label htmlFor="deal-premium-mode">Payment frequency</Label>
                    <Select value={form.premiumMode} onValueChange={(value) => update("premiumMode", value as PremiumMode)}>
                      <SelectTrigger id="deal-premium-mode" className="h-11 sm:h-10"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">Monthly</SelectItem><SelectItem value="quarterly">Quarterly</SelectItem>
                        <SelectItem value="semiannual">Semiannual</SelectItem><SelectItem value="annual">Annual</SelectItem>
                        <SelectItem value="single_pay">Single Pay</SelectItem><SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {factor === null && (
                    <Field label="Annual paid premium" id="deal-paid-premium" value={form.annualizedPaidPremium} onChange={(value) => update("annualizedPaidPremium", value)} type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="Enter for this frequency" />
                  )}
                  <Field label="Face amount" id="deal-face" value={form.faceAmount} onChange={(value) => update("faceAmount", value)} type="number" min="1" step="1" inputMode="decimal" placeholder="e.g., 50000" />
                  <div className="sm:col-span-2">
                    <Field
                      label="Policy number"
                      id="deal-policy"
                      value={form.policyNumber}
                      onChange={(value) => { update("policyNumber", sanitizePolicyInput(value)); setPolicyCheck({ state: "idle" }); }}
                      onBlur={() => { void checkPolicyNumber(); }}
                      placeholder="Copy from the carrier portal"
                      autoComplete="off"
                    />
                    <p className="mt-1 text-sm text-muted-foreground">Required. If the policy number is not issued yet, enter the application number.</p>
                    {policyCheck.state === "shared" ? !splitOpen && (
                      <div role="alert" className="mt-2 space-y-1 text-sm">
                        <p>{policyCheck.message} Only select a comp split if this is the same sale and you closed it together. For new coverage, keep the draft and <Link className="underline" to="/dashboard/help?tab=desk">request a policy review in Support Desk</Link>.</p>
                        <Button id="deal-split-guidance" type="button" variant="outline" size="sm" onClick={() => {
                          setSplitOpen(true);
                          requestAnimationFrame(() => document.getElementById("deal-split-partner")?.focus());
                        }}>This was a comp split</Button>
                      </div>
                    ) : policyCheck.state !== "idle" && (
                      <p className={cn("text-xs", policyCheck.state === "checking" ? "text-muted-foreground" : "text-destructive")} role={policyCheck.state === "checking" ? "status" : "alert"}>
                        {policyCheck.state === "checking" ? "Checking for a duplicate…" : policyCheck.message}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-4 rounded-lg border border-border p-3">
                  <label className="flex min-h-8 items-center gap-2 text-sm font-medium">
                    <input type="checkbox" className="size-4 accent-primary" checked={splitOpen}
                      onChange={(event) => {
                        setSplitOpen(event.target.checked);
                        setShareMatchDismissed(!event.target.checked && Boolean(shareMatch));
                        if (!event.target.checked) {
                          autoPartner.current = null;
                          setForm((current) => ({ ...current, splitPartnerAgentId: "", splitSharePercent: "", splitUsePartnerPortal: false }));
                          setSplitSearch("");
                          setSplitPartnerName("");
                        }
                      }} />
                    Comp split with another agent
                  </label>
                  {shareMatch && !splitOpen && (
                    <p role="status" className="mt-2 text-sm">
                      This client matches a deal {shareMatch.writer_name} already posted. Posting still links you to that deal as a shared deal.
                    </p>
                  )}
                  {splitOpen && (
                    <div className="mt-2 space-y-3">
                      {autoMatched && shareMatch && (
                        <p role="status" className="rounded-md border border-primary/30 bg-primary/5 p-2 text-sm">
                          <strong>Shared deal found.</strong> {shareMatch.writer_name} already posted this client (matched on {shareMatch.matched_on}).{" "}
                          {shareMatch.strength === "proven"
                            ? `Posting links you to that deal and splits it evenly, or at the share you enter up to half. ${shareMatch.writer_name} can adjust it.`
                            : `Posting links you to that deal and ${shareMatch.writer_name} confirms your share. Add the policy number or the exact premium to share it right away.`}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        If your partner already posted this sale, enter the same policy number and choose them below. Both of you can track the policy. The writing agent confirms how you split the AP.
                      </p>
                      {form.splitPartnerAgentId ? (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <strong>{splitPartnerName || "Selected split partner"}</strong>
                          <Button type="button" variant="ghost" size="sm" onClick={() => {
                            if (autoMatched) { autoPartner.current = null; setShareMatchDismissed(true); }
                            update("splitPartnerAgentId", "");
                            setSplitPartnerName("");
                          }}>Change partner</Button>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <Field label="Find split partner" id="deal-split-partner" value={splitSearch}
                            onChange={setSplitSearch} placeholder="Start typing the agent’s name" autoComplete="off" />
                          {splitPartners.isFetching && <p role="status" className="text-sm">Searching for agents…</p>}
                          {splitPartners.isError && <p role="status" className="text-sm text-destructive">
                            Could not load agents. <button type="button" className="underline" onClick={() => void splitPartners.refetch()}>Retry</button>
                          </p>}
                          {splitPartners.isSuccess && splitPartners.data.length === 0 &&
                            <p role="status" className="text-sm">No eligible agent matches that name.</p>}
                          {splitPartners.data?.map((agent) => (
                            <Button key={agent.agent_id} type="button" variant="outline" size="sm" className="mr-2"
                              onClick={() => {
                                update("splitPartnerAgentId", agent.agent_id);
                                setSplitPartnerName(agent.display_name);
                              }}>{agent.display_name}</Button>
                          ))}
                        </div>
                      )}
                      <Field label="Your agreed production share (%) (optional)" placeholder="Blank means an even split, confirmed by the writing agent" id="deal-split-share" value={form.splitSharePercent}
                        onChange={(value) => update("splitSharePercent", value)} type="number" min="0.01" max="99.99"
                        step="0.01" inputMode="decimal" />
                      <label className="flex min-h-8 items-center gap-2 text-sm">
                        <input type="checkbox" className="size-4 accent-primary" checked={form.splitUsePartnerPortal}
                          onChange={(event) => update("splitUsePartnerPortal", event.target.checked)} />
                        The application went through my partner’s carrier portal
                      </label>
                    </div>
                  )}
                </div>
                {carrierBook.isError && <p role="status" className="mt-3 text-sm">Carrier history could not refresh. Verify existing coverage in the carrier portal before writing.</p>}
                {previousPolicies.length > 0 && <aside role="status" className="mt-3 rounded-lg border border-border p-3 text-sm">
                  <strong>Review existing coverage before writing</strong>
                  <p>This writing agent has carrier records under the same client name. Confirm the insured’s identity, existing coverage and reason for additional coverage with your manager. A different payment card does not distinguish policies.</p>
                  <ul>{previousPolicies.map(policy => <li key={policy.key}>{policy.policyNumber || "Number unavailable"} · {policy.statusLabel} · {policy.soldOn || "Sale date unavailable"}{policy.chargeback ? " · Recorded chargeback" : ""}</li>)}</ul>
                </aside>}
                <div className="mt-4 space-y-1.5" role="group" aria-labelledby="deal-lead-type-label">
                  <Label id="deal-lead-type-label">What kind of lead was this?</Label>
                  <div className="flex flex-wrap gap-2">
                    {LEAD_TYPES.map((type) => (
                      <button
                        key={type.key}
                        type="button"
                        aria-pressed={form.leadSource === type.label}
                        title={type.hint}
                        onClick={() => update("leadSource", type.label)}
                        className={cn(
                          "min-h-11 rounded-full border px-4 text-sm font-semibold transition-colors",
                          form.leadSource === type.label ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted",
                        )}
                      >
                        {type.label}
                      </button>
                    ))}
                  </div>
                </div>
                {form.leadSource === "POS" && (
                  <div className="mt-4 space-y-2 rounded-lg border border-border p-3" role="group" aria-labelledby="deal-replaced-policy-label">
                    <p id="deal-replaced-policy-label" className="text-sm font-semibold text-foreground">Replacing an old policy? (optional)</p>
                    <p className="text-sm text-muted-foreground">Enter the client’s email and they get the steps to cash out the old policy as soon as you post. Leave blank if this is not a replacement.</p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <div className="space-y-1.5"><Label htmlFor="deal-client-email">Client email</Label><Input id="deal-client-email" type="email" inputMode="email" autoComplete="off" value={form.clientEmail ?? ""} onChange={(event) => update("clientEmail", event.target.value)} maxLength={254} /></div>
                      <div className="space-y-1.5"><Label htmlFor="deal-replaced-company">Old company</Label><Input id="deal-replaced-company" value={form.replacedCompany ?? ""} onChange={(event) => update("replacedCompany", event.target.value)} maxLength={80} placeholder="Senior Life" /></div>
                      <div className="space-y-1.5"><Label htmlFor="deal-replaced-policy-number">Old policy number</Label><Input id="deal-replaced-policy-number" value={form.replacedPolicyNumber ?? ""} onChange={(event) => update("replacedPolicyNumber", event.target.value)} maxLength={40} /></div>
                    </div>
                  </div>
                )}
                <p className="win-policy-total mt-4 text-sm text-muted-foreground">
                  Annual premium <strong className="text-base text-foreground">{formatMoney(calculatedAnnualPaid)}</strong> / year
                </p>
              </Section>

              <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="outline" className="h-11 w-full justify-between sm:h-10">
                    <span>{detailsOpen ? "Hide the optional details" : "More details (optional)"}</span>
                    <ChevronDown className={cn("h-4 w-4 transition-transform", detailsOpen && "rotate-180")} aria-hidden="true" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-5 pt-5">
              <Section title="Dates and payment" description="Only if you have them now. The sale date already counts for today.">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Field label="Sale date" id="deal-application-date" value={form.applicationDate} onChange={(value) => update("applicationDate", value)} type="date" max={today} />
                    <p className="text-xs text-muted-foreground">Change it to log an older sale.</p>
                  </div>
                  <Field label="Effective date" id="deal-effective-date" value={form.effectiveDate} onChange={(value) => update("effectiveDate", value)} type="date" hint={startDateHint(form.effectiveDate, form.applicationDate)} />
                  <div className="space-y-1.5">
                    <Label htmlFor="deal-payment-method">Payment method</Label>
                    <Select value={form.paymentMethod || "not_recorded"} onValueChange={(value) => update("paymentMethod", value === "not_recorded" ? "" : value as PaymentMethod)}>
                      <SelectTrigger id="deal-payment-method" className="h-11 sm:h-10"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="not_recorded">Not set yet</SelectItem>
                        <SelectItem value="bank_draft">Bank draft</SelectItem>
                        <SelectItem value="credit_card">Credit card</SelectItem>
                        <SelectItem value="debit_card">Debit card</SelectItem>
                        <SelectItem value="direct_express">Direct Express</SelectItem>
                        <SelectItem value="check">Check</SelectItem>
                        <SelectItem value="social_security">Social Security</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Field label="Draft day" id="deal-draft-day" value={form.draftDay} onChange={(value) => update("draftDay", value)} type="number" min="1" max="28" step="1" inputMode="numeric" placeholder="1 to 28" />
                  <div className="space-y-1.5">
                    <Label htmlFor="deal-policy-status">Policy status</Label>
                    <Select value={reportedStatus} onValueChange={(value) => setForm(current => ({ ...current, policyStatus: value as PolicyStatus, policyStatusSelected: true }))}>
                      <SelectTrigger id="deal-policy-status" className="h-11 sm:h-10"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(["Issued, Not Paid", "Active", "In Review", "Pending", "Approved", "Lapse Pending", "Lapsed", "Cancelled", "Withdrawn", "Not Taken", "Postponed", "Declined"] as PolicyStatus[]).map((status) => <SelectItem key={status} value={status}>{status}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </Section>

              <Section
                title="Beneficiaries (Optional)"
                description="Record the beneficiaries attached to this policy. This information stays private to authorized users."
                action={
                  <Button type="button" variant="outline" size="sm" className="h-9 gap-2" onClick={addBeneficiary} disabled={form.beneficiaries.length >= 10}>
                    <Plus className="h-4 w-4" /> Add Beneficiary
                  </Button>
                }
              >
                <div className="space-y-3">
                  {form.beneficiaries.length === 0 && (
                    <p className="rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
                      No beneficiaries added. This is optional — the deal posts without them.
                    </p>
                  )}
                  {form.beneficiaries.map((beneficiary, index) => (
                    <div key={beneficiary.id} className="rounded-lg border border-border bg-muted/10 p-3">
                      <div className="mb-3 flex items-center justify-between">
                        <p className="text-sm font-medium">Beneficiary {index + 1}</p>
                        <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label={`Remove beneficiary ${index + 1}`} onClick={() => removeBeneficiary(index)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="First name" id={`deal-beneficiary-first-${index}`} value={beneficiary.firstName} onChange={(value) => updateBeneficiary(index, { firstName: value })} />
                        <Field label="Last name" id={`deal-beneficiary-last-${index}`} value={beneficiary.lastName} onChange={(value) => updateBeneficiary(index, { lastName: value })} />
                        <Field label="Relationship" id={`deal-beneficiary-relationship-${index}`} value={beneficiary.relationship} onChange={(value) => updateBeneficiary(index, { relationship: value })} placeholder="e.g., Spouse" />
                        <Field label="Allocation %" id={`deal-beneficiary-allocation-${index}`} value={beneficiary.allocationPct} onChange={(value) => updateBeneficiary(index, { allocationPct: value })} type="number" min="0" max="100" step="0.01" inputMode="decimal" placeholder="Optional" />
                      </div>
                    </div>
                  ))}
                </div>
              </Section>

              {(
                <Section title="Notes (Optional)" description="Any additional notes about this deal, client health, or application details.">
                  <Textarea id="deal-notes" value={form.notes} onChange={(event) => update("notes", event.target.value)} rows={4} maxLength={2000} placeholder="Any additional notes about this deal, client health, or application details…" />
                  <p className="mt-1 text-right text-xs text-muted-foreground">{form.notes.length} / 2000</p>
                </Section>
              )}

              {(
                <Section title="Supporting document (Optional)" description="Private evidence stays restricted to this deal. Not required to post.">
                  <div className="rounded-lg border border-dashed border-border p-4">
                    <Input ref={fileInput} id="deal-evidence" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="h-11 pt-2 sm:h-10" onChange={(event) => uploadEvidence(event.target.files?.[0])} disabled={uploading} />
                    {uploading && <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Uploading privately…</p>}
                    <div className="mt-3 space-y-2">
                      {evidence.map((file) => (
                        <div key={file.id} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
                          <span className="min-w-0 truncate"><FileCheck2 className="mr-2 inline h-4 w-4" />{file.original_file_name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{Math.ceil(file.size_bytes / 1024)} KB · {file.scan_status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </Section>
              )}

                </CollapsibleContent>
              </Collapsible>
            </div>

            {postError && <p role="alert" className="px-5 pt-2 text-sm text-destructive">{postError}</p>}
            <DialogFooter className="flex-row items-center justify-between gap-3 border-t border-border px-5 py-4 sm:justify-between">
              <p className="min-w-0 text-xs text-muted-foreground" aria-live="polite">
                {missing.length > 0
                  ? <>Still needed: {missing.join(", ")}.</>
                  : validateStep(0) || validateStep(1) || validateStep(2) || "Ready to post."}
              </p>
              <Button type="submit" className="h-11 shrink-0 gap-2 sm:h-10" disabled={saving || recovering}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} Post Deal
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, description, action, children, sectionRef }: { sectionRef?: React.RefObject<HTMLElement>; title: string; description: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section ref={sectionRef} tabIndex={sectionRef ? -1 : undefined} aria-label={title} className="win-form-section rounded-lg border border-border bg-card/40 p-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">{title}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Field({ label, id, value, onChange, hint, ...props }: { label: string; id: string; value: string; onChange: (value: string) => void; hint?: string | null } & Omit<React.ComponentProps<typeof Input>, "id" | "value" | "onChange">) {
  // The hint waits until the field is left: a half-typed year always looks wrong.
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input {...props} id={id} value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={hint ? `${id}-hint` : undefined} className="peer h-11 sm:h-10" />
      {hint && <p id={`${id}-hint`} className="text-xs font-medium text-warning peer-focus:hidden">{hint}</p>}
    </div>
  );
}

function ReviewItem({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-md border border-border bg-background px-3 py-2"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-0.5 break-words text-sm font-medium capitalize">{value || "—"}</dd></div>;
}
