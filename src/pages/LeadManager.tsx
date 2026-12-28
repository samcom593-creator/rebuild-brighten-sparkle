import { ClientAge } from "@/components/ClientAge";
import { Link, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { LeadRecordingPlayer } from "@/components/leads/LeadRecordingPlayer";
import { useAuth } from "@/hooks/useAuth";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { cn } from "@/lib/utils";
import { POS_POLICY_AGE_OPTIONS, TIER_STYLE, flagBadges, tierLegendFor } from "@/lib/leadBundles";
import { EMPTY_WORK_FILTERS, LEAD_PACK_COLUMNS, OUTCOME_OPTIONS, holdLabels, leadFilterProblems, workFilterParams, type LeadPackRow, type LeadWorkFilters } from "@/lib/leadManagerFilters";
import { LeadFilterSelect, LeadPagination, LeadSearchField } from "@/components/leads/LeadWorklistControls";
import { ChargebackCards } from "@/components/leads/ChargebackCards";
import { CombinedServiceCalls } from "@/components/leads/CombinedServiceCalls";
import { LeadContactInventory } from "@/components/leads/LeadContactInventory";
import { AccessSwitchboard } from "@/components/leads/AccessSwitchboard";
import { AgentDropBrief } from "@/components/leads/AgentDropBrief";
import "@/components/leads/lead-manager.css";
import {
  CHARGEBACK_FLAG, PACK_SIZE_CHOICES, POOL_FLAGS, POOL_TIERS, describeDrop, parseDropRoster, recentRecipients,
  type AgentDropMemory, type DropRecipe, type PoolKey,
} from "@/lib/leadDropMemory";
import { LeadUseReview } from "@/components/leads/LeadUseReview";
import { LeadScoreboard } from "@/components/leads/LeadScoreboard";
import { DealProof } from "@/components/leads/DealProof";
import { useLeadPagination } from "@/hooks/useLeadPagination";
import { matchesLeadQuery } from "@/lib/leadWorklist";
import { formatTimeAgo } from "@/lib/dateUtils";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import {
  Send, Download, Archive, DollarSign, AlertTriangle, UserRound, X,
  Trophy, Phone, RotateCcw, ClipboardList, Users as UsersIcon, Check,
  ChevronDown, ChevronsUpDown, Mic, EyeOff, Pause, Play, Undo2, Hourglass,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { DialerSeatPanel } from "@/components/leads/DialerSeatPanel";

/**
 * Lead Manager — the one console Sam + Aisha use to package leads and drop them
 * into an agent's portal. One switch picks the POOL; the filters and tiers adapt;
 * you open the agent drop-down, tap a name, and drop the pack. A resale ledger stops
 * a lead going out twice and Do-Not-Call numbers are held back (and counted, so
 * the number makes sense). Dropped leads land on the agent's My Leads page.
 *
 * Pools: marketing (owned client_leads), dialer (ReadyMode graded calls),
 * rewrite (booking calls where data was collected but never booked — the easy
 * re-writes), winback (lapsed/cancelled policies, re-approached by our OWN agents;
 * a Vantage filter, never a resale of anything in force). Backed by the
 * lead_pool_* / lead_bundle_* / lead_closers_leaderboard RPCs, all gated server
 * side by can_view_sold_calls().
 */

// Admin RPCs aren't in the drifted committed types.ts — shallow-cast (repo pattern).
// MUST stay .bind(supabase): a bare `supabase.rpc as ...` detaches the method, so `this`
// is undefined at call time and every query on this page throws before reaching the
// network ("Cannot read properties of undefined (reading 'rest')") — live 11-03→11-09.
type RpcResult = { data: unknown; error: { message: string; code?: string } | null };
type RpcCall = PromiseLike<RpcResult> & { abortSignal: (signal: AbortSignal) => PromiseLike<RpcResult> };
const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcCall;

const POOLS: { key: PoolKey; label: string; blurb: string }[] = [
  { key: "marketing", label: "Marketing", blurb: "Owned aged leads" },
  { key: "dialer", label: "Dialer", blurb: "Every ReadyMode lead" },
  { key: "rewrite", label: "Re-write pile", blurb: "Collected, never booked" },
  { key: "winback", label: "Win-back", blurb: "Lapsed policies" },
];

const POOL_LABEL = Object.fromEntries(POOLS.map((entry) => [entry.key, entry.label])) as Record<PoolKey, string>;

const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
/** 189,349 reads as 189.3K: the tile is for a glance, the exact number is on hover and in the preview. */
const compactCount = (n: number) => (n < 10_000 ? n.toLocaleString() : compactFmt.format(n));

type PoolCounts = {
  total: number;
  by_tier: Record<string, number>;
  under_9mo: number;
  dnc_excluded: number;
  client_excluded?: number;
  review_excluded?: number;
  matching?: number;
  resold_excluded: number;
  in_bundle_excluded: number;
  /** When the pool snapshot the counts read from was last refreshed (MP-LEAD-MANAGER-15). */
  as_of?: string | null;
  sample: Array<{
    first_name: string | null; last_name: string | null; phone_masked: string;
    state: string | null; age: number | null; tier: string; tags: string | null;
    flags: Record<string, unknown>; lead_age_days: number; under_9mo: boolean;
  }>;
};

const poolSnapshotPhoenix = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix", dateStyle: "medium", timeStyle: "short",
});

function inventorySnapshotLabel(asOf: string): string {
  const date = new Date(asOf);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : `${poolSnapshotPhoenix.format(date)} Arizona time`;
}

/** What a pool can be filtered by, with how many leads each choice holds (lead_pool_facets). */
type Facet = { k: string; n: number };
type PoolFacets = { states: Facet[]; no_state: number; campaigns: Facet[] };
/** One person holding leads (lead_holder_board). */
type Holder = {
  user_id: string; name: string; packs: number; live_leads: number; unworked: number; worked: number;
  follow_ups: number; sold: number; pause_reason?: string | null; oldest_unworked_at: string | null; last_worked_at: string | null;
  last_sign_in_at: string | null; recordings: number; paused: boolean; view_paused?: boolean;
};
type LeadRecording = {
  id: string; created_at: string; path: string; summary: string | null; sentiment: string | null;
  agent: string | null; lead_name: string | null; state: string | null; tier: string | null; status: string | null;
};
type AssignableAgent = { user_id: string; agent_id: string; display_name: string; subagency: string | null; is_live?: boolean;
  /** Why this agent cannot take a pack today (Inactive, Terminated...). Null when they can. Only the main drop picker asks for these. */
  held_reason?: string | null };
type RecentBundle = {
  bundle_id: string; name: string; note: string | null; created_at: string; archived_at: string | null;
  live_items: number; sold: number; under_9mo: number; resold: boolean;
  worked: number; dialed: number; last_worked_at: string | null;
  holders: Array<{ user_id: string; name: string | null; granted_at: string; worked: number; dialed: number }>;
};
type Closer = {
  user_id: string; display_name: string | null; dropped: number; worked: number;
  sold: number; appointments: number; recorded: number; sold_rate: number | null;
};

function csvField(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const deFanged = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(deFanged) ? `"${deFanged.replace(/"/g, '""')}"` : deFanged;
}
function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const body = [headers.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))].join("\n");
  const blob = new Blob([`${body}\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
type DropRequest = {
  agent: AssignableAgent; pool: PoolKey; filters: Record<string, unknown>; limit: number; note: string;
};

class EmptyDrop extends Error {
  readonly detectedAt = Date.now();
}

class UnconfirmedDrop extends Error {
  constructor(agent: string) {
    super(`Couldn’t confirm delivery to ${agent}. Check Recent drops before sending another pack.`);
  }
}

const ROSTER_CACHE_KEY = "lead-agent-roster-v2"; // v2: rows carry is_live

function readRosterCache(userId: string, includeHeld = false): AssignableAgent[] | null {
  try {
    const raw = localStorage.getItem(`${ROSTER_CACHE_KEY}${includeHeld ? ":all" : ""}:${userId}`);
    if (!raw) return null;
    const rows = JSON.parse(raw) as AssignableAgent[];
    const sound = Array.isArray(rows) && rows.length > 0
      && rows.every((r) => typeof r?.user_id === "string" && typeof r?.display_name === "string");
    return sound ? rows : null;
  } catch {
    return null;
  }
}

function writeRosterCache(userId: string, rows: AssignableAgent[], includeHeld = false) {
  try {
    localStorage.setItem(`${ROSTER_CACHE_KEY}${includeHeld ? ":all" : ""}:${userId}`, JSON.stringify(rows));
  } catch {
    return; // storage unavailable (private window) — the roster just won't survive reloads
  }
}

// Both pickers use the last successful roster for the current account when a
// live read fails. Ordinary reads and retries use the SDK's session lifecycle.
// includeHeld (Sam 2026-12-10: "search and add every agent"): also list agents who cannot take a pack
// today, each with the reason, so the owner can find anyone and turn them back on.
function useAgentRoster(includeHeld = false, enabled = true) {
  const { user } = useAuth();
  const userId = user?.id;
  const q = useQuery<AssignableAgent[]>({
    queryKey: ["assignable-agents-all", userId, includeHeld],
    enabled: enabled && Boolean(userId),
    queryFn: async () => {
      const { data, error } = await rpc("lead_assignable_agents", includeHeld ? { p_search: null, p_include_held: true } : { p_search: null });
      if (error) throw error;
      const rows = (data as AssignableAgent[]) ?? [];
      if (userId) writeRosterCache(userId, rows, includeHeld);
      return rows;
    },
    retry: 1,
    staleTime: 120_000,
    // Sam's network flaps (documented Wi-Fi / MagicDNS drops): the app default
    // networkMode:"offlineFirst" would serve a cached-empty roster and refuse the
    // network while the browser momentarily looks offline.
    networkMode: "always",
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchInterval: (query) => (query.state.status === "error" ? 20_000 : false),
  });
  const fallback = useMemo(() => userId ? readRosterCache(userId, includeHeld) ?? [] : [], [userId, includeHeld]);
  const roster = q.data ?? fallback;
  // True when what's on screen is the cached list, not a confirmed live read.
  const degraded = roster.length > 0 && (q.isError || !q.data);
  return {
    roster,
    degraded,
    isLoading: q.isPending && roster.length === 0,
    isError: q.isError,
    isFetching: q.isFetching,
    refetch: q.refetch,
  };
}

// One clean drop-down for every "pick an agent" moment on this page (Sam,
// 2026-11-09: the always-visible 66-chip wall was "bulky and ugly" — he asked
// for a drop-down he taps open, taps a name, done). Search inside the panel is
// optional; the list itself is the primary surface, sized for thumbs.
function AgentDropdown({
  agents, degraded, isLoading, selectedId, onPick, placeholder, disabled, widthClass, hint,
}: {
  agents: AssignableAgent[];
  degraded: boolean;
  isLoading: boolean;
  selectedId?: string | null;
  onPick: (a: AssignableAgent) => void;
  placeholder: string;
  disabled?: boolean;
  widthClass?: string;
  /** A short line beside each name (their usual states); it is searchable, so "TX" finds who takes Texas. */
  hint?: (agent: AssignableAgent) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const selected = selectedId ? agents.find((a) => a.user_id === selectedId) ?? null : null;
  // Sam (2026-11-09): "the only people who I'm gonna possibly get leads will be
  // agents who are marked as live, in the field." Default list = is_live agents
  // (field stage OR pack history — see lead_assignable_agents). Typing a search
  // or tapping "Show all" spans everyone, and granting to someone new creates
  // the grant row that marks them live, so the short list maintains itself.
  // is_live !== false (not === true) so pre-v2 cached rows without the field
  // still render instead of blanking the list.
  const live = agents.filter((a) => a.is_live !== false && !a.held_reason);
  const expanded = showAll || query.trim().length > 0 || live.length === 0;
  const shown = expanded
    ? agents
    : selected && !live.some((a) => a.user_id === selected.user_id)
      ? [...live, selected]
      : live;
  const hiddenCount = agents.length - live.length;
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setShowAll(false); setQuery(""); } }}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-label={selected ? selected.display_name : placeholder}
          aria-expanded={open}
          disabled={disabled}
          className={cn("h-11 justify-between px-3 font-normal", widthClass ?? "w-full sm:w-80")}
        >
          <span className="flex min-w-0 items-center gap-2">
            <UserRound className={cn("h-4 w-4 shrink-0", selected ? "text-primary" : "opacity-50")} />
            <span className={cn("truncate", !selected && "text-muted-foreground")}>
              {selected ? selected.display_name : isLoading ? "Loading agents…" : placeholder}
            </span>
            {selected?.subagency && (
              <Badge variant="outline" className="shrink-0 text-[10px]">{selected.subagency}</Badge>
            )}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search all agents…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-72">
            {degraded && (
              <div className="flex items-center gap-1.5 border-b border-border/50 px-3 py-1.5 text-[11px] text-amber-400">
                <AlertTriangle className="h-3 w-3 shrink-0" /> Refreshing — showing the last known list. Tapping works.
              </div>
            )}
            <CommandEmpty>{isLoading ? "Loading agents…" : "No agents match."}</CommandEmpty>
            {shown.map((a) => (
              <CommandItem
                key={a.user_id}
                value={`${a.display_name} ${a.subagency ?? ""} ${hint?.(a) ?? ""} ${a.held_reason ?? ""}`}
                onSelect={() => { onPick(a); setOpen(false); }}
                className="gap-2 py-2.5"
              >
                <Check className={cn("h-4 w-4 shrink-0", selectedId === a.user_id ? "text-primary opacity-100" : "opacity-0")} />
                <span className="flex-1 truncate">{a.display_name}</span>
                {hint?.(a) && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground" aria-hidden="true">{hint(a)}</span>}
                {a.held_reason && <span className="lm-held shrink-0">{a.held_reason}</span>}
                {a.subagency && <span className="shrink-0 text-xs text-muted-foreground">{a.subagency}</span>}
              </CommandItem>
            ))}
          </CommandList>
          {!expanded && hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="flex w-full items-center justify-center gap-1 border-t border-border/50 px-3 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Show all {agents.length} agents
            </button>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

async function loadFacets(pool: PoolKey): Promise<PoolFacets> {
  const { data, error } = await rpc("lead_pool_facets", { p_source: pool });
  if (error) throw error;
  const f = (data ?? {}) as Partial<PoolFacets>;
  return { states: f.states ?? [], no_state: f.no_state ?? 0, campaigns: f.campaigns ?? [] };
}

/** Lead types, as the dialer pool's ReadyMode campaign names spell them (Sam 2026-12-10: "every single lead type ... including americo"). */
const LEAD_FAMILIES: { key: string; label: string; match: RegExp }[] = [
  { key: "fex", label: "Final expense", match: /fex|final/i },
  { key: "vet", label: "Veterans", match: /vet/i },
  { key: "gen", label: "General", match: /general/i },
  { key: "ben", label: "Beneficiary", match: /benef/i },
  { key: "pol", label: "Policyholders", match: /policyholder/i },
  { key: "mortgage", label: "Mortgage", match: /mortgage/i },
];

const HELD_TEXT: Record<string, string> = {
  Inactive: "inactive",
  Terminated: "terminated",
  "Marked as left": "marked as left the team",
  "Merged profile": "a merged profile. Pick their main profile instead",
  "Hiring record closed": "closed in Hiring. Re-open their hire first",
};
const TURN_ON_REASONS = new Set(["Inactive", "Terminated", "Marked as left"]);

// Sam 2026-12-10: "i should be able to search and add every agent". Anyone can be picked; a held agent
// shows why, and the owner turns them back on in one tap (lead_agent_turn_on, same change as Activate on the roster).
function HeldAgentPanel({ agent, onTurnedOn }: { agent: AssignableAgent; onTurnedOn: () => void }) {
  const reason = agent.held_reason ?? "";
  const first = agent.display_name.split(" ")[0];
  const turnOn = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      const { error } = await rpc("lead_agent_turn_on", { p_user_id: agent.user_id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success(`${agent.display_name} is back on. Drop their pack.`); onTurnedOn(); },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <div className="lm-held-panel" role="status">
      <p>
        <b>{agent.display_name}</b> is {HELD_TEXT[reason] ?? reason.toLowerCase()}. A pack can't reach them until they're back on.
        {TURN_ON_REASONS.has(reason) && <small>Same as Activate on the roster: their portal opens again. Their dialer seat stays as it is.</small>}
      </p>
      {TURN_ON_REASONS.has(reason) && (
        <Button type="button" className="h-11" disabled={turnOn.isPending} onClick={() => turnOn.mutate()}>
          {turnOn.isPending ? "Turning on…" : `Turn ${first} back on`}
        </Button>
      )}
    </div>
  );
}

type Report = "Recent drops" | "Top closers" | "Call recordings";

const LEAD_MANAGER_PATH = "/dashboard/lead-manager";
const LEAD_VIEWS = [
  { value: "assign", label: "Drop leads" },
  { value: "chargebacks", label: "Chargebacks" },
  { value: "combined-calls", label: "Combined Calls" },
  { value: "work", label: "Follow-up" },
  { value: "access", label: "Access" },
  { value: "history", label: "History" },
  { value: "inventory", label: "Inventory" },
] as const;

export default function LeadManager() {
  const { isAdmin } = useAuth();
  const [params] = useSearchParams();
  const requestedView = params.get("view");
  const views = LEAD_VIEWS.filter((item) => isAdmin || (item.value !== "access" && item.value !== "combined-calls"));
  const view = views.find((item) => item.value === requestedView)?.value ?? "assign";
  const renderWorkspace = view === "assign" || view === "history";

  return (
    <div className="lm-workspace mx-auto max-w-6xl space-y-4 p-2 sm:p-4">
      <PageHeader title="Lead Manager" />
      <nav aria-label="Lead Manager views" className="lm-view-nav lm-view-nav--primary">
        {views.map(({ value, label }) => (
          <Link key={value} to={value === "assign" ? LEAD_MANAGER_PATH : `${LEAD_MANAGER_PATH}?view=${value}`}
            aria-current={view === value ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
      {renderWorkspace && <LeadAssignmentWorkspace history={view === "history"} startWithChargebacks={params.get("drop") === "chargebacks"} />}
      {view === "work" && <LeadWorkQueue section={params.get("section")} />}
      {view === "access" && <AccessSwitchboard initialFilter="on" />}
      {view === "chargebacks" && <ChargebackCards action={
        <Button asChild className="h-11"><Link to={`${LEAD_MANAGER_PATH}?drop=chargebacks`}><Send className="mr-1.5 h-4 w-4" />Drop chargebacks</Link></Button>
      } />}
      {view === "combined-calls" && <CombinedServiceCalls />}
      {view === "inventory" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-11"><Link to="/dashboard/consumer-import">Import consumers</Link></Button>
          </div>
          {isAdmin && <LeadContactInventory />}
        </div>
      )}
    </div>
  );
}

const FOLLOW_UP_SECTIONS = [
  { value: "review", label: "Needs review" },
  { value: "assigned", label: "Assigned leads" },
  { value: "sales", label: "Leads vs. sales" },
  { value: "proof", label: "Deal proof" },
] as const;

function LeadWorkQueue({ section }: { section: string | null }) {
  const queryClient = useQueryClient();
  const active = FOLLOW_UP_SECTIONS.find(({ value }) => value === section)?.value ?? "review";
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
    void queryClient.invalidateQueries({ queryKey: ["lead-pool"] });
    void queryClient.invalidateQueries({ queryKey: ["lead-pool-tiles"] });
  };

  return (
    <div className="space-y-4">
      <nav className="lm-view-nav lm-view-nav--secondary" aria-label="Follow-up views">
        {FOLLOW_UP_SECTIONS.map(({ value, label }) => (
          <Link key={value} to={`${LEAD_MANAGER_PATH}?view=work&section=${value}`}
            aria-current={active === value ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
      {active === "review" && <LeadUseReview />}
      {active === "assigned" && <HolderBoard onChange={refresh} />}
      {active === "sales" && <LeadScoreboard onChange={refresh} />}
      {active === "proof" && <DealProof />}
    </div>
  );
}

function LeadAssignmentWorkspace({ history, startWithChargebacks }: { history: boolean; startWithChargebacks: boolean }) {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [pool, setPool] = useState<PoolKey>("marketing");

  // filter state (shared object; controls shown depend on pool)
  const [tiers, setTiers] = useState<Set<string>>(new Set());
  const [flags, setFlags] = useState<Set<string>>(() => new Set(startWithChargebacks ? [CHARGEBACK_FLAG] : []));
  const [states, setStates] = useState<Set<string>>(new Set());
  const [campaigns, setCampaigns] = useState<Set<string>>(new Set());
  const [minAge, setMinAge] = useState("");
  const [maxAge, setMaxAge] = useState("");
  const [vantageOnly, setVantageOnly] = useState(false);
  const [workFilters, setWorkFilters] = useState<LeadWorkFilters>({ ...EMPTY_WORK_FILTERS });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewFilters, setPreviewFilters] = useState<Record<string, unknown> | null>(null);
  const [report, setReport] = useState<Report>("Recent drops");
  const dropInFlight = useRef(false);
  const [sort, setSort] = useState("tier");
  const [packSize, setPackSize] = useState("100");
  const limit = Number(packSize);
  const validSize = Number.isInteger(limit) && limit >= 1 && limit <= 5000;
  const [note, setNote] = useState("");
  // Sam 2026-11-10: a button to hide the packs that ARE being worked, so the ones an
  // agent is sitting on (dropped, still untouched) are all that's left on screen.
  const [notWorkedOnly, setNotWorkedOnly] = useState(false);
  const workFilterCount = Object.values(workFilters).filter((value) => value.trim()).length;
  const filterCount = tiers.size + flags.size + states.size + campaigns.size + Number(!!minAge) + Number(!!maxAge)
    + Number(vantageOnly) + workFilterCount + Number(sort !== "tier");
  const filterProblems = leadFilterProblems(workFilters, minAge, maxAge);

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  // Shared tap-roster (see useAgentRoster above) — the same list BundleManage taps from.
  const agentsRoster = useAgentRoster(true, !history);
  const agents = agentsRoster.roster;
  const agent = agents.find((row) => row.user_id === selectedAgentId);
  const refreshAgents = () => { void agentsRoster.refetch(); };

  // What the page remembers about each agent: their states, their usual states, what they are holding and the
  // last packs dropped to them (lead_drop_roster). Sam, 2026-12-08: "make me have to do less typing, make it
  // easier to remember ... different agents and their states, and their preferred states." The license file
  // this used to show was empty or out of date for most of the people leads go to. If this read fails the
  // form still works by hand.
  const memoryQuery = useQuery<Map<string, AgentDropMemory>>({
    queryKey: ["lead-drop-roster"],
    enabled: !history,
    queryFn: async () => {
      const { data, error } = await rpc("lead_drop_roster");
      if (error) throw error;
      return parseDropRoster(data);
    },
    staleTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const memory = memoryQuery.data;
  const agentMemory = agent ? memory?.get(agent.user_id) : undefined;
  const recents = useMemo(() => (memory ? recentRecipients(agents, memory) : []), [agents, memory]);
  // Whose usual states are sitting in the State filter. Picking the next agent replaces them, or clears them
  // when nothing is remembered for that agent, so one agent's states are never dropped to another by accident.
  const [autoStatesFor, setAutoStatesFor] = useState<string | null>(null);
  // An agent picked before the memory finished loading: their states are filled in when it arrives.
  const statesOwed = useRef<string | null>(null);
  const setStatesByHand = (next: Set<string>) => { statesOwed.current = null; setStates(next); };
  useEffect(() => {
    const owed = statesOwed.current;
    if (!owed || !memory) return;
    statesOwed.current = null;
    const usual = memory.get(owed)?.usual ?? [];
    if (owed === selectedAgentId && usual.length) { setStates(new Set(usual)); setAutoStatesFor(owed); }
  }, [memory, selectedAgentId]);

  const pickAgent = (next: AssignableAgent) => {
    if (agent?.user_id === next.user_id) { statesOwed.current = null; setSelectedAgentId(null); return; }
    setSelectedAgentId(next.user_id);
    const usual = memory?.get(next.user_id)?.usual ?? [];
    statesOwed.current = memory ? null : next.user_id;
    if (usual.length) { setStates(new Set(usual)); setAutoStatesFor(next.user_id); }
    else if (autoStatesFor && autoStatesFor !== next.user_id) { setStates(new Set()); setAutoStatesFor(null); }
  };

  const resetFilters = () => {
    statesOwed.current = null;
    setTiers(new Set()); setFlags(new Set()); setStates(new Set()); setCampaigns(new Set());
    setMinAge(""); setMaxAge(""); setVantageOnly(false); setWorkFilters({ ...EMPTY_WORK_FILTERS }); setSort("tier");
    setAutoStatesFor(null);
  };

  const selectPool = (next: PoolKey) => {
    setPool(next);
    resetFilters();
    setAdvancedOpen(false);
    setPreviewFilters(null);
    // Changing the pool clears the filters, not who the pack is for: their usual states go straight back in.
    if (agent && agentMemory?.usual.length) { setStates(new Set(agentMemory.usual)); setAutoStatesFor(agent.user_id); }
  };
  // "Send the same again": the whole form is set to a pack this agent was dropped before.
  const applyRecipe = (recipe: DropRecipe) => {
    statesOwed.current = null;
    setPool(recipe.pool);
    setTiers(new Set(recipe.filters.tiers)); setFlags(new Set(recipe.filters.flags));
    setStates(new Set(recipe.filters.states)); setCampaigns(new Set(recipe.filters.campaigns));
    setMinAge(recipe.filters.minAge); setMaxAge(recipe.filters.maxAge); setVantageOnly(recipe.filters.vantageOnly);
    setWorkFilters({ ...EMPTY_WORK_FILTERS }); setSort(recipe.filters.sort);
    setPackSize(String(recipe.limit));
    setAdvancedOpen(false); setPreviewFilters(null);
    setAutoStatesFor(agent?.user_id ?? null);
    document.getElementById("drop-lead-pack")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const selectPos = (source: "dialer" | "marketing") => {
    selectPool(source);
    if (source === "dialer") setTiers(new Set(["pos"]));
    else {
      setFlags(new Set(["pos_inventory"]));
      setSort("departed");
    }
    setAdvancedOpen(true);
  };

  const selectChargebacks = () => { selectPool("marketing"); setFlags(new Set([CHARGEBACK_FLAG])); };

  const filters = useMemo(() => {
    const f: Record<string, unknown> = { ...workFilterParams(workFilters), sort };
    if (workFilters.policyStanding === "current_client" && !workFilters.hold) f.hold = "current_client";
    if (tiers.size) f.tiers = Array.from(tiers);
    if (flags.size) f.require_flags = Array.from(flags);
    // Every pool carries a state and an age now (MP-LEAD-MANAGER-RM): the dialer pool from the
    // lead's ReadyMode file, win-back and re-write from the lead's own record, the phone's area
    // code where nothing better is on file. So the same filters apply to all four.
    if (states.size) f.states = Array.from(states);
    if (campaigns.size) f.campaigns = Array.from(campaigns);
    if (minAge) f.min_age = Number(minAge);
    if (maxAge) f.max_age = Number(maxAge);
    if (vantageOnly) f.vantage_only = true;
    return f;
  }, [tiers, flags, states, campaigns, minAge, maxAge, vantageOnly, workFilters, sort]);

  const showPosCarriers = pool === "marketing" && flags.has("pos_inventory");
  const showChargebacks = pool === "marketing" && flags.has(CHARGEBACK_FLAG);
  const carrierFlag = [...flags].find(flag => flag.startsWith("pos_carrier:")) ?? "";
  const policyAgeFlag = [...flags].find(flag => flag.startsWith("pos_age:")) ?? "";
  const setPosFlag = (prefix: string, value: string) => setFlags(previous => {
    const next = new Set([...previous].filter(flag => !flag.startsWith(prefix)));
    if (value) next.add(value);
    return next;
  });
  const posCarriers = useQuery<{ value: string; label: string }[]>({
    queryKey: ["lead-pos-carriers"],
    enabled: !history,
    queryFn: async () => {
      const { data, error } = await rpc("lead_pos_carriers");
      if (error) throw error;
      return (data ?? []) as { value: string; label: string }[];
    },
    staleTime: 5 * 60_000,
  });

  // per-pool switch totals + tier mix (unfiltered). One RPC for all four pools
  // (lead_pool_tiles: reads the 10-min mat_lead_pool snapshot since MP-15, ~1.2s,
  // was ~2.8s live) cached for 10 minutes — this is what
  // made the page FEEL slow: it used to fire four counts calls (~5.7s of DB
  // work, marketing scanned twice) on every single visit.
  // MP-WIB-ADMIN-RENDER-HEALTH-3: the pool tiles / closers board / recent drops
  // each defaulted `data` with no error signal, so a dead RPC rendered empty
  // pools, an empty leaderboard and "Nothing dropped yet" — a calm, all-quiet
  // lead desk at the moment the feed had died. The queryFns already threw; these
  // now carry the error handle and the sections surface it.
  const totalsQuery = useQuery<Record<string, { total: number; by_tier: Record<string, number> }>>({
    queryKey: ["lead-pool-tiles"],
    enabled: !history,
    queryFn: async () => {
      const { data, error } = await rpc("lead_pool_tiles");
      if (error) throw error;
      return (data ?? {}) as Record<string, { total: number; by_tier: Record<string, number> }>;
    },
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
  });
  const totals = totalsQuery.data ?? {};

  // A preview is optional and describes exactly the filters selected when it was requested.
  // The chargeback list is short, so its count is always shown.
  const shouldPreview = (showChargebacks || previewFilters === filters) && filterProblems.length === 0;
  const countsQuery = useQuery<PoolCounts>({
    queryKey: ["lead-pool", pool, filters],
    enabled: !history && shouldPreview,
    queryFn: async ({ signal }) => {
      const { data, error } = await rpc("lead_pool_counts", { p_source: pool, p_filters: filters }).abortSignal(signal);
      if (error) throw error;
      if (!data || typeof (data as PoolCounts).total !== "number") throw new Error("The matching lead count was not returned. Retry the preview.");
      return data as PoolCounts;
    },
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const counts = shouldPreview ? countsQuery.data : undefined;
  const previewCurrent = !!counts && !countsQuery.isFetching && !countsQuery.isError;
  const countValue = (key: keyof PoolCounts) => {
    if (!shouldPreview || filterProblems.length || countsQuery.isError) return "—";
    if (!previewCurrent) return "…";
    const value = counts?.[key];
    return typeof value === "number" ? value.toLocaleString() : "—";
  };

  // The states and campaigns that can be picked in this pool, with counts. Read from the same
  // 10-minute snapshot as the counts; cached per pool.
  const facetsQuery = useQuery<PoolFacets>({
    queryKey: ["lead-pool-facets", pool],
    enabled: !history,
    queryFn: () => loadFacets(pool),
    staleTime: 10 * 60_000,
  });
  // The lead-type row reads the dialer pool's campaigns whatever pool is open (same cache entry as that pool's facets).
  const dialerFacets = useQuery<PoolFacets>({
    queryKey: ["lead-pool-facets", "dialer"],
    enabled: !history,
    queryFn: () => loadFacets("dialer"),
    staleTime: 10 * 60_000,
  });
  const families = LEAD_FAMILIES.map((family) => {
    const hits = (dialerFacets.data?.campaigns ?? []).filter((c) => family.match.test(c.k));
    return { ...family, names: hits.map((c) => c.k), total: hits.reduce((sum, c) => sum + c.n, 0) };
  }).filter((family) => family.names.length > 0);
  const familyOn = (names: string[]) => pool === "dialer" && campaigns.size === names.length && names.every((name) => campaigns.has(name));
  const pickFamily = (names: string[]) => { selectPool("dialer"); setCampaigns(new Set(names)); };
  const pickCarrier = (value: string) => { selectPos("marketing"); setFlags(new Set(["pos_inventory", `pos_carrier:${value}`])); setSort("premium"); };
  const facets = facetsQuery.data ?? { states: [], no_state: 0, campaigns: [] };
  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (k: string) =>
    setter((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // internal-nav-href-allow:auth-recovery — a dead/stale session needs a full app reboot, not an in-SPA nav that keeps the broken client in memory.
  const goLogin = () => window.location.assign("/login");

  const recentQuery = useQuery<RecentBundle[]>({
    queryKey: ["lead-bundles-recent"],
    enabled: history && report === "Recent drops",
    queryFn: async () => {
      const { data, error } = await rpc("lead_bundle_recent", { p_limit: 50 });
      if (error) throw error;
      return (data as RecentBundle[]) ?? [];
    },
    staleTime: 15_000,
  });
  const recent = recentQuery.data ?? [];

  const closersQuery = useQuery<Closer[]>({
    queryKey: ["lead-closers"],
    enabled: history && report === "Top closers",
    queryFn: async () => {
      const { data, error } = await rpc("lead_closers_leaderboard");
      if (error) throw error;
      return (data as Closer[]) ?? [];
    },
    staleTime: 30_000,
  });
  const closers = closersQuery.data ?? [];

  const assign = useMutation({
    retry: false,
    // Never queue a delivery to run later when the browser comes back online.
    networkMode: "always",
    mutationFn: async (request: DropRequest) => {
      let result: RpcResult;
      try {
        result = await rpc("lead_pool_assign", {
          p_source: request.pool, p_filters: request.filters, p_limit: request.limit,
          p_agent_user_id: request.agent.user_id, p_name: null, p_note: request.note.trim() || null,
        });
      } catch {
        throw new UnconfirmedDrop(request.agent.display_name);
      }
      if (result.error) {
        if (result.error.code === "22023" && result.error.message.startsWith("No assignable leads remain")) {
          throw new EmptyDrop(result.error.message);
        }
        // These PostgreSQL errors roll the transaction back. A missing HTTP response cannot confirm that.
        if (["22023", "23514", "42501", "40001", "40P01", "55P03", "57014"].includes(result.error.code ?? "")) {
          if (result.error.code === "57014") throw new Error("The drop timed out. No leads were assigned. Try a smaller pack or narrow the filters.");
          throw new Error(result.error.message);
        }
        throw new UnconfirmedDrop(request.agent.display_name);
      }
      const receipt = result.data as { bundle_id?: string; agent_user_id?: string; agent?: string; items?: number; reclaimed?: number } | null;
      const sameAgent = receipt?.agent_user_id === undefined
        ? receipt?.agent === request.agent.display_name
        : receipt.agent_user_id === request.agent.user_id;
      if (!receipt || typeof receipt.bundle_id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.bundle_id)
          || !sameAgent || typeof receipt.items !== "number" || !Number.isInteger(receipt.items) || receipt.items < 1 || receipt.items > request.limit) {
        throw new UnconfirmedDrop(request.agent.display_name);
      }
      const reclaimed = typeof receipt.reclaimed === "number" && receipt.reclaimed > 0
        ? ` ${receipt.reclaimed.toLocaleString()} came from packs where nobody had called them.` : "";
      return `${receipt.items.toLocaleString()} lead${receipt.items === 1 ? "" : "s"} delivered to ${request.agent.display_name}’s My Leads.${reclaimed}`;
    },
    onSuccess: (_message, request) => {
      setSelectedAgentId(null); setNote(""); setPreviewFilters(null);
      void queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
      void queryClient.invalidateQueries({ queryKey: ["lead-drop-roster"] });
      void queryClient.invalidateQueries({ queryKey: ["lead-pool"], refetchType: "none" });
      // The chargeback count stays on screen, so read it again after a drop.
      if ((request.filters.require_flags as string[] | undefined)?.includes(CHARGEBACK_FLAG)) {
        void queryClient.invalidateQueries({ queryKey: ["lead-pool", request.pool, request.filters], exact: true });
      }
    },
    onError: (error: Error, request: DropRequest) => {
      if (error instanceof EmptyDrop) {
        void queryClient.invalidateQueries({ queryKey: ["lead-pool", request.pool, request.filters], exact: true });
        setPreviewFilters(request.filters);
      }
      if (error instanceof UnconfirmedDrop) {
        setSelectedAgentId(null);
        void queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
        setReport("Recent drops");
      }
    },
    onSettled: () => { dropInFlight.current = false; },
  });

  const emptyAttempt = assign.variables?.pool === pool && assign.variables.filters === filters && assign.error instanceof EmptyDrop
    ? assign.error : null;
  const emptyInventory = counts?.total === 0 || (emptyAttempt &&
    !(previewCurrent && counts.total > 0 && countsQuery.dataUpdatedAt >= emptyAttempt.detectedAt));

  function dropPack() {
    if (!agent || !validSize || filterProblems.length || emptyInventory || dropInFlight.current) return;
    dropInFlight.current = true;
    if (countsQuery.isFetching) {
      setPreviewFilters(null);
      void queryClient.cancelQueries({ queryKey: ["lead-pool", pool, filters], exact: true });
    }
    assign.mutate({ agent, pool, filters, limit, note });
  }

  const savePrefs = useMutation({
    mutationFn: async (input: { user_id: string; states: string[]; usual: string[] }) => {
      const { error } = await rpc("lead_drop_prefs_set", { p_user: input.user_id, p_states: input.states, p_usual: input.usual });
      if (error) throw new Error(error.message);
    },
    // Show the saved list at once; the next read confirms it.
    onMutate: (input) => {
      queryClient.setQueryData<Map<string, AgentDropMemory>>(["lead-drop-roster"], (current) => {
        const known = current?.get(input.user_id);
        if (!current || !known) return current;
        return new Map(current).set(input.user_id, { ...known, states: input.states, usual: input.usual, saved: true });
      });
    },
    onSuccess: () => { toast.success("Saved. Filled in for you from now on."); },
    onError: (error: Error) => { toast.error(error.message || "Could not save their states"); },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["lead-drop-roster"] }),
  });

  const archive = useMutation({
    mutationFn: async (bundleId: string) => {
      const { error } = await rpc("lead_bundle_archive", { p_bundle: bundleId });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Archived"); queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] }); },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not archive"),
  });

  async function exportPack(b: RecentBundle) {
    const { data, error } = await rpc("lead_bundle_export_detail", { p_bundle: b.bundle_id });
    if (error) { toast.error("Could not export pack"); return; }
    const allRows = (data as LeadPackRow[]) ?? [];
    const safeRows = allRows.filter((r) => !r.hold_reasons);
    const rows = safeRows.map((r) => LEAD_PACK_COLUMNS.map(([key]) => r[key]));
    downloadCsv(`${b.name.replace(/[^\w.-]+/g, "_")}.csv`, LEAD_PACK_COLUMNS.map(([, title]) => title), rows);
    toast.success(`Exported ${rows.length} leads${allRows.length > rows.length ? `; ${allRows.length - rows.length} held records excluded` : ""}`);
  }

  const tierOpts = POOL_TIERS[pool];
  const flagOpts = POOL_FLAGS[pool];
  const facetStates = facetsQuery.data?.states;
  const stateCounts = useMemo(() => new Map((facetStates ?? []).map((row) => [row.k, row.n])), [facetStates]);
  // What will be sent, in the same words as the remembered packs, so the two can be compared at a glance.
  const dropLine = describeDrop(pool, POOL_LABEL[pool], {
    tiers: [...tiers], flags: [...flags], states: [...states], campaigns: [...campaigns], minAge, maxAge, vantageOnly, sort,
  }) + (workFilterCount ? ` · ${workFilterCount} work history filter${workFilterCount === 1 ? "" : "s"}` : "");

  return (
    <>
      <div className="lm-assignment" hidden={history}>
        <div className="min-w-0 space-y-3">
      {/* WHO: the agent comes first, because who it is for decides the states. */}
      <Card id="drop-who" className="lm-card scroll-mt-24">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2.5 text-base">Agent</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <AgentDropdown
              agents={agents}
              degraded={agentsRoster.degraded}
              isLoading={agentsRoster.isLoading}
              selectedId={agent?.user_id ?? null}
              onPick={pickAgent}
              placeholder="Pick an agent…"
              disabled={assign.isPending}
              hint={(row) => memory?.get(row.user_id)?.usual.join(", ")}
            />
            {agent && (
              <Button type="button" size="icon" variant="ghost" className="h-11 w-9 shrink-0"
                disabled={assign.isPending} onClick={() => { statesOwed.current = null; setSelectedAgentId(null); }} aria-label="Clear picked agent">
                <X className="h-4 w-4" />
              </Button>
            )}
            <Button type="button" size="icon" variant="ghost" className="h-11 w-9 shrink-0" onClick={refreshAgents}
              disabled={agentsRoster.isFetching} aria-label="Refresh agent list" title="Refresh agent list">
              <RotateCcw className={cn("h-4 w-4", agentsRoster.isFetching && "animate-spin")} />
            </Button>
          </div>
          {recents.length > 0 && (
            <details className="text-sm"><summary className="lm-disclosure">Recent recipients</summary>
            <div className="flex flex-wrap gap-2 pb-2" role="group" aria-label="Recently dropped to">
              {recents.map((row) => {
                const on = agent?.user_id === row.user_id;
                const unworked = memory?.get(row.user_id)?.unworked ?? 0;
                return (
                  <Button key={row.user_id} type="button" size="sm" variant={on ? "default" : "outline"} className="h-11 rounded-full"
                    aria-pressed={on} disabled={assign.isPending} onClick={() => pickAgent(row)}
                    title={unworked > 0 ? `${unworked.toLocaleString()} leads not called yet` : "No uncalled leads"}>
                    {row.display_name}
                    <span className={cn("lm-left", unworked > 0 ? "lm-left--some" : "lm-left--none")}>{unworked > 0 ? `${unworked.toLocaleString()} left` : "0 left"}</span>
                  </Button>
                );
              })}
            </div>
            </details>
          )}
          {agent?.held_reason && <HeldAgentPanel key={`held-${agent.user_id}`} agent={agent} onTurnedOn={() => void agentsRoster.refetch()} />}
          {/* Sam 2026-12-09: pick an agent -> their dialer seat and its switch. Owner only (hidden for anyone else). */}
          {agent && <DialerSeatPanel key={`dl-${agent.user_id}`} userId={agent.user_id} />}
          {agent && (
            <AgentDropBrief
              key={agent.user_id}
              agentName={agent.display_name}
              memory={agentMemory}
              loading={memoryQuery.isPending}
              failed={memoryQuery.isError}
              onRetry={() => void memoryQuery.refetch()}
              selected={states}
              onSelect={setStatesByHand}
              stateCounts={stateCounts}
              poolLabels={POOL_LABEL}
              onRecipe={applyRecipe}
              onSave={(nextStates, usual) => savePrefs.mutate({ user_id: agent.user_id, states: nextStates, usual })}
              saving={savePrefs.isPending}
              disabled={assign.isPending}
            />
          )}

          {memoryQuery.isError && !agent && (
            <QueryState status="error" label="each agent’s saved states" error={memoryQuery.error} onRetry={() => void memoryQuery.refetch()} compact />
          )}
          {agents.length === 0 && !agentsRoster.isLoading && !agentsRoster.isError && (
            <p className="text-sm text-muted-foreground">No agents are currently eligible to receive leads.</p>
          )}
          {agents.length === 0 && agentsRoster.isError && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-red-400">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Couldn't load agents — retrying automatically.
              <Button type="button" size="sm" variant="outline" onClick={refreshAgents}>Refresh now</Button>
              <Button type="button" size="sm" variant="ghost" onClick={goLogin}>Log in again</Button>
              <Button type="button" size="sm" variant="ghost" onClick={hardReset}>Reload fresh</Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* POOL SWITCH */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {POOLS.map((p) => {
          const on = pool === p.key;
          return (
            <button key={p.key} type="button" onClick={() => { if (!on) selectPool(p.key); }}
              aria-pressed={on} className="lm-pool-choice" title={p.blurb}>
              <span>{p.label}</span>
              {totals[p.key] && <small>{compactCount(totals[p.key].total)}</small>}
            </button>
          );
        })}
      </div>
      <details className="rounded-lg border border-border/70 px-3" open>
        <summary className="lm-disclosure">Lead type shortcuts</summary>
        <div className="flex flex-wrap gap-2 pb-2">
          <Button type="button" variant="outline" className="h-11" aria-pressed={pool === "dialer" && tiers.size === 1 && tiers.has("pos")} onClick={() => selectPos("dialer")}>Readymode POS</Button>
          <Button type="button" variant="outline" className="h-11" aria-pressed={showPosCarriers} onClick={() => selectPos("marketing")}>Policy-info POS</Button>
          <Button type="button" variant="outline" className="h-11" aria-pressed={showChargebacks} onClick={selectChargebacks}>Chargebacks</Button>
        </div>
        <div className="lm-types w-full pb-3" role="group" aria-label="Lead types">
          <Button variant="outline" asChild><Link to="?view=chargebacks">Chargeback policies</Link></Button>
          {posCarriers.data?.map((carrier) => (
            <Button key={carrier.value} type="button" variant="outline" className="h-11" aria-pressed={showPosCarriers && carrierFlag === `pos_carrier:${carrier.value}`}
              onClick={() => pickCarrier(carrier.value)}>{carrier.label} policyholders</Button>
          ))}
          {families.map((family) => (
            <Button key={family.key} type="button" variant="outline" className="h-11" aria-pressed={familyOn(family.names)}
              onClick={() => pickFamily(family.names)} title={family.names.join(", ")}>
              {family.label}<small>{compactCount(family.total)}</small>
            </Button>
          ))}
        </div>
      </details>
      {totalsQuery.isError && (
        <QueryState status="error" label="lead pool totals" error={totalsQuery.error} onRetry={() => void totalsQuery.refetch()} compact />
      )}

        </div>
        <aside className="lm-drop-panel min-w-0">
      <Card id="drop-lead-pack" tabIndex={-1} className="lm-card scroll-mt-24">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <CardTitle className="text-base">Drop into agent portal</CardTitle>
            <a href="#lead-drop-filters" className="lm-filter-jump min-h-11 items-center text-sm font-medium text-primary">Filters</a>
          </div>
          <p className="text-sm text-muted-foreground" data-testid="drop-line">{dropLine}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm" data-testid="drop-recipient">
            {agent ? <>To <span className="font-medium">{agent.display_name}</span> · </> : null}
            <a href="#drop-who" className="font-medium text-primary underline-offset-4 hover:underline">{agent ? "Change" : "Pick an agent"}</a>
          </p>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Label htmlFor="drop-pack-size">Pack size</Label>
            <div className="lm-pack-sizes" role="group" aria-label="Pack size choices">
              {PACK_SIZE_CHOICES.map((size) => (
                <Button key={size} type="button" size="sm" variant={limit === size ? "default" : "outline"} className="h-11 rounded-full"
                  aria-pressed={limit === size} disabled={assign.isPending} onClick={() => setPackSize(String(size))}>
                  {size.toLocaleString()}
                </Button>
              ))}
            </div>
            <Input id="drop-pack-size" type="number" min={1} max={5000} step={1} inputMode="numeric" value={packSize}
              onChange={(event) => setPackSize(event.target.value)} disabled={assign.isPending} aria-invalid={!validSize}
              aria-describedby={!validSize ? "pack-size-error" : undefined} className="h-11 w-24" />
            {!validSize && <span id="pack-size-error" role="alert">Enter a whole number from 1 to 5,000.</span>}
          </div>
          <details>
            <summary className="lm-disclosure">{note ? "Edit pack note" : "Add a note"}</summary>
            <Input disabled={assign.isPending} placeholder="Shown with the pack" value={note}
              onChange={(e) => setNote(e.target.value)} aria-label="Pack note" />
          </details>

          <Button type="button" data-primary-action size="lg" className="h-auto min-h-11 w-full whitespace-normal sm:w-auto"
            disabled={!agent || !!agent.held_reason || !validSize || filterProblems.length > 0 || emptyInventory || assign.isPending}
            onClick={dropPack}>
            <Send className="mr-1.5 h-4 w-4 shrink-0" />
            {assign.isPending ? "Dropping…"
              : agent && validSize ? `Drop up to ${limit.toLocaleString()} into ${agent.display_name}'s portal` : "Drop leads"}
          </Button>
          {showChargebacks && previewCurrent && counts.total > 0 && <p role="status" className="text-sm">
            {counts.total.toLocaleString()} chargeback policyholder{counts.total === 1 ? "" : "s"} ready to drop.
          </p>}
          {assign.isSuccess && <p role="status" className="text-sm font-medium">{assign.data}</p>}
          {emptyInventory && <div className="space-y-1 text-sm" role="status">
            <p>No leads are ready for these filters.{previewCurrent && !!counts.review_excluded &&
              ` ${counts.review_excluded.toLocaleString()} awaiting import review.`}</p>
            {previewCurrent && <InPacksNote count={counts.in_bundle_excluded} />}
            <Button type="button" size="sm" variant="outline" disabled={countsQuery.isFetching}
              onClick={() => void countsQuery.refetch()}>{countsQuery.isFetching ? "Checking availability…" : "Recheck availability"}</Button>
          </div>}
          {assign.isError && !(assign.error instanceof EmptyDrop) && (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{assign.error.message}</p>
              {assign.error instanceof UnconfirmedDrop && (
                <Link to={`${LEAD_MANAGER_PATH}?view=history`} className="inline-flex min-h-11 items-center font-medium underline">Open recent drops</Link>
              )}
            </div>
          )}
        </CardContent>
      </Card>

        </aside>
        <div id="lead-drop-filters" tabIndex={-1} className="lm-filter-panel min-w-0 scroll-mt-24">
      {/* FILTER + PREVIEW */}
      <Card className="lm-card">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
          <div>
            <CardTitle className="flex items-center gap-2.5 text-base">{POOL_LABEL[pool]} filters</CardTitle>
            {filterCount > 0 && <p className="mt-1 text-sm text-muted-foreground">{filterCount} active</p>}
          </div>
          {filterCount > 0 && <Button type="button" variant="ghost" className="h-11" onClick={resetFilters}><RotateCcw className="mr-2 h-4 w-4" />Reset filters</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {showPosCarriers && <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="pos-carrier">Reported policy carrier</Label>
              <select id="pos-carrier" className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm" value={carrierFlag} onChange={event => setPosFlag("pos_carrier:", event.target.value)}>
                <option value="">All carriers</option>
                {posCarriers.data?.map(carrier => <option key={carrier.value} value={`pos_carrier:${carrier.value}`}>{carrier.label}</option>)}
              </select>
              {posCarriers.isError && <QueryState status="error" label="POS carrier options" error={posCarriers.error} onRetry={() => void posCarriers.refetch()} compact />}
            </div>
            <LeadFilterSelect label="Policy age" value={policyAgeFlag} onChange={value => setPosFlag("pos_age:", value)}>
              <option value="">All policy ages</option>
              {POS_POLICY_AGE_OPTIONS.map(option => <option key={option.value} value={`pos_age:${option.value}`}>{option.label}</option>)}
            </LeadFilterSelect>
            <label className="flex items-center gap-2 self-end pb-3 text-sm">
              <Checkbox checked={flags.has("pos_departed_producer")} onCheckedChange={() => toggleIn(setFlags)("pos_departed_producer")} />
              Departed agents only
            </label>
          </div>}
          <div className="grid items-end gap-3 sm:grid-cols-3">
            <LeadFilterSelect label="Policy standing" value={workFilters.policyStanding}
              onChange={value => setWorkFilters(previous => ({ ...previous, policyStanding: value }))}>
              <option value="">All policy standings</option>
              <option value="current_client">Existing client on file</option>
              <option value="unverified">No verified policy match</option>
              <option value="lapsing">Lapsed in book</option>
              <option value="gone">Other out of force</option>
            </LeadFilterSelect>
            {showPosCarriers && isAdmin && <Button asChild variant="outline" className="h-11">
              <Link to={`${LEAD_MANAGER_PATH}?view=combined-calls`}>Open Combined Calls</Link>
            </Button>}
          </div>
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Tier</Label>
            <div className="flex flex-wrap gap-2">
              {tierOpts.map((t) => {
                const on = tiers.has(t.v);
                return (
                  <Button key={t.v} type="button" size="sm" variant={on ? "default" : "outline"} className="h-11 rounded-full" aria-pressed={on}
                    onClick={() => toggleIn(setTiers)(t.v)}>
                    {t.label}
                    {previewCurrent && counts?.by_tier?.[t.v] != null && <span className="ml-1.5 text-xs opacity-70">{counts.by_tier[t.v].toLocaleString()}</span>}
                  </Button>
                );
              })}
            </div>
            <details>
              <summary className="lm-disclosure">What the tiers mean</summary>
            <ul className="grid gap-x-4 gap-y-1 rounded-lg border border-border/60 bg-muted/20 p-3 text-xs sm:grid-cols-2" data-testid="tier-legend">
              {tierLegendFor(pool).map((t) => (
                <li key={t.tier} className="flex items-start gap-2">
                  <Badge variant="outline" className={cn("h-5 shrink-0 font-normal", TIER_STYLE[t.tier] ?? "")}>
                    {t.tier === "pos" ? "POS" : t.tier === "F" ? "Fresh" : t.tier}
                  </Badge>
                  <span className="text-muted-foreground">{t.desc}</span>
                </li>
              ))}
            </ul>
            </details>
          </div>

          {flagOpts.length > 0 && (
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">Must have</Label>
              <div className="flex flex-wrap gap-2">
                {flagOpts.map((f) => {
                  const on = flags.has(f.key);
                  return (
                    <Button key={f.key} type="button" size="sm" variant={on ? "default" : "outline"} className="h-11 rounded-full" aria-pressed={on}
                      onClick={() => toggleIn(setFlags)(f.key)}>
                      {f.label}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="lm-filter-grid">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">State</Label>
              <MultiPick label="States" placeholder="All states" options={facets.states} selected={states}
                onToggle={(code) => { statesOwed.current = null; toggleIn(setStates)(code); }} onClear={() => setStatesByHand(new Set())} />
            </div>
            {facets.campaigns.length > 0 && (
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">ReadyMode campaign</Label>
                <MultiPick label="Campaigns" placeholder="All campaigns" options={facets.campaigns} selected={campaigns}
                  onToggle={toggleIn(setCampaigns)} onClear={() => setCampaigns(new Set())} />
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="lead-min-age" className="text-sm text-muted-foreground">Min age</Label>
              <Input id="lead-min-age" type="number" min="0" step="1" inputMode="numeric" value={minAge} onChange={(e) => setMinAge(e.target.value)} placeholder="Any" className="h-11" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lead-max-age" className="text-sm text-muted-foreground">Max age</Label>
              <Input id="lead-max-age" type="number" min="0" step="1" inputMode="numeric" value={maxAge} onChange={(e) => setMaxAge(e.target.value)} placeholder="Any" className="h-11" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Sort</Label>
              <Select value={sort} onValueChange={setSort}>
                <SelectTrigger aria-label="Sort order" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="tier">Best tier first</SelectItem>
                  <SelectItem value="chargeback">Younger leads first</SelectItem>
                    {showPosCarriers && <SelectItem value="premium">Highest premium first</SelectItem>}
                    {showPosCarriers && <SelectItem value="departed">Departed agents first</SelectItem>}
                  <SelectItem value="oldest">Oldest first</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="rounded-xl border border-border/70">
            <Button type="button" variant="ghost" className="h-12 w-full justify-between rounded-xl px-4" aria-expanded={advancedOpen} aria-controls="lead-work-filters" onClick={() => setAdvancedOpen((value) => !value)}>
              <span>Work history and source filters{workFilterCount > 0 ? ` (${workFilterCount})` : ""}</span><ChevronDown className={cn("h-4 w-4 transition-transform", advancedOpen && "rotate-180")} />
            </Button>
            {advancedOpen && <div id="lead-work-filters"><WorkFilterControls value={workFilters} onChange={setWorkFilters} /></div>}
          </div>
          {filterProblems.length > 0 && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            <p className="font-medium">Fix these filters to preview or assign leads.</p><ul className="mt-1 list-inside list-disc">{filterProblems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
          </div>}

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {pool === "winback" && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={vantageOnly} onCheckedChange={(v) => setVantageOnly(Boolean(v))} />
                Vantage only
              </label>
            )}
          </div>

          {!shouldPreview && (
            <Button type="button" variant="outline" className="h-11" disabled={filterProblems.length > 0}
              onClick={() => setPreviewFilters(filters)}>Load exact preview</Button>
          )}
          {/* STAT TILES */}
          {shouldPreview && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StatTile label="Matching records" value={countValue("matching")} />
            <StatTile label="Ready to drop" value={countValue("total")} accent />
            <StatTile label="Lead age under 9 months" value={countValue("under_9mo")} warn={!!counts?.under_9mo} />
            <StatTile label="Held: Do-Not-Call" value={countValue("dnc_excluded")} />
            <StatTile label="Held: existing client" value={countValue("client_excluded")} />
            <StatTile label="Held: already assigned" value={countValue("in_bundle_excluded")} />
            <StatTile label="Held: distributed" value={countValue("resold_excluded")} />
            <StatTile label="Held: import review" value={countValue("review_excluded")} />
          </div>}
          {shouldPreview && !previewCurrent && filterProblems.length === 0 && !countsQuery.isError && <p role="status" className="text-sm text-muted-foreground">Updating the matching leads preview…</p>}
          {previewCurrent && counts?.total === 0 && <div className="rounded-lg border border-dashed border-border p-4 text-sm">
            {workFilters.policyStanding === "current_client" && (counts.client_excluded ?? 0) > 0
              ? <p>Existing clients are held from lead drops. Use Combined Calls for policy servicing.</p>
              : <><p className="font-medium">No assignable leads match these filters.</p><p className="mt-1 text-muted-foreground">Broaden the filters or inspect the hold totals above.</p>
                <InPacksNote count={counts.in_bundle_excluded} /></>}
            {filterCount > 0 && <Button type="button" variant="outline" className="mt-3 h-11" onClick={resetFilters}>Clear pool filters</Button>}
          </div>}
          {shouldPreview && countsQuery.isError && <QueryState status="error" label="matching leads" error={countsQuery.error} onRetry={() => void countsQuery.refetch()} compact />}
          {facetsQuery.isError && (
            <QueryState status="error" label="the state and campaign lists" error={facetsQuery.error} onRetry={() => void facetsQuery.refetch()} compact />
          )}
          {(minAge || maxAge) && pool !== "marketing" && (
            <p className="text-xs text-muted-foreground">An age filter leaves out leads with no age on file.</p>
          )}
          {previewCurrent && counts?.as_of && (
            <p className="text-xs text-muted-foreground" data-testid="pool-snapshot-age">
              Inventory snapshot as of <time dateTime={counts.as_of}>{inventorySnapshotLabel(counts.as_of)}</time>. The full inventory rebuild runs overnight. Assignments use this inventory and check current do-not-call, active assignment, and previous distribution records before assigning. Hold totals may overlap for the same phone.
            </p>
          )}

          {previewCurrent && (counts?.sample?.length ?? 0) > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border/60">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left">Name</th>
                    <th className="px-3 py-2 text-left">Phone</th>
                    <th className="px-3 py-2 text-left">Tier</th>
                    <th className="px-3 py-2 text-left">Context / holds</th>
                  </tr>
                </thead>
                <tbody>
                  {(counts?.sample ?? []).slice(0, 12).map((s, i) => (
                    <tr key={`${s.phone_masked}-${i}`} className="border-t border-border/40">
                      <td className="px-3 py-1.5">
                        {[s.first_name, s.last_name].filter(Boolean).join(" ") || "—"}
                        {(s.state || s.age) && <span className="ml-1 text-xs text-muted-foreground">{[s.state, s.age].filter(Boolean).join(" · ")}</span>}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-xs">{s.phone_masked}</td>
                      <td className="px-3 py-1.5">
                        <Badge variant="outline" className={TIER_STYLE[s.tier] ?? TIER_STYLE.C}>{s.tier}</Badge>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex flex-wrap gap-1">
                          {holdLabels(s.flags).map((label) => <Badge key={label} variant="outline" className="text-[10px] text-amber-300">{label}</Badge>)}
                          {flagBadges(s.flags, s.under_9mo).filter((b) => b.key !== "current_client").slice(0, 4).map((b) => (
                            <Badge key={b.key} variant="outline" className={cn("text-[10px]", b.cls)}>{b.label}</Badge>
                          ))}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {[typeof s.flags.last_caller === "string" && s.flags.last_caller,
                            typeof s.flags.last_outcome === "string" && s.flags.last_outcome.replace(/_/g, " "),
                            typeof s.flags.times_called === "number" && `${s.flags.times_called} attempts`,
                            typeof s.flags.last_touched_at === "string" && formatTimeAgo(s.flags.last_touched_at)].filter(Boolean).join(" · ")}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="px-3 py-1.5 text-xs text-muted-foreground">Preview of the first matches. Phones are masked until dropped.</div>
            </div>
          )}
        </CardContent>
      </Card>

        </div>
      </div>

      {history && <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Lead activity">
        {(["Recent drops", "Top closers", "Call recordings"] as const).map((name) => (
          <Button key={name} type="button" variant={report === name ? "default" : "outline"} className="h-11"
            aria-pressed={report === name} onClick={() => setReport(name)}>{name}</Button>
        ))}
      </div>
      {/* CLOSERS LEADERBOARD */}
      {report === "Top closers" && <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Trophy className="h-4 w-4 text-primary" /> Top closers
          </CardTitle>
        </CardHeader>
        <CardContent>
          {closersQuery.isPending ? (
            <QueryState status="loading" label="the closers leaderboard" compact />
          ) : closersQuery.isError ? (
            <QueryState status="error" label="the closers leaderboard" error={closersQuery.error} onRetry={() => void closersQuery.refetch()} compact />
          ) : closers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No closes yet. Drop some packs and the leaderboard lights up as agents sell.</p>
          ) : (
            <div className="space-y-1.5">
              {closers.slice(0, 10).map((c, i) => (
                <div key={c.user_id} className="flex items-center gap-3 rounded-lg border border-border/50 px-3 py-2">
                  <span className={cn("w-6 text-center text-sm font-bold tabular-nums",
                    i === 0 ? "text-primary" : "text-muted-foreground")}>{i + 1}</span>
                  <span className="flex-1 truncate text-sm font-medium">{c.display_name ?? "Agent"}</span>
                  <span className="text-xs text-muted-foreground">{c.worked}/{c.dropped} worked</span>
                  {c.recorded > 0 && <Badge variant="outline" className="text-[10px]"><Phone className="mr-1 h-3 w-3" />{c.recorded}</Badge>}
                  <Badge variant="outline" className="bg-green-600/15 border-green-600/40 text-green-300">{c.sold} sold</Badge>
                  {c.sold_rate != null && <span className="w-12 text-right text-xs font-semibold text-primary">{c.sold_rate}%</span>}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>}

      {/* RECENT DROPS */}
      {report === "Recent drops" && <div className="space-y-3">
        {(() => {
          // Packs dropped to an agent and still untouched = the agent is sitting on
          // their leads. Oldest first so the worst offenders are at the top.
          const notWorked = recent.filter((b) => !b.archived_at && b.live_items > 0 && b.worked === 0 && b.dialed === 0);
          const shown = notWorkedOnly
            ? [...notWorked].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))
            : recent;
          return (
        <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold"><ClipboardList className="h-4 w-4" /> Recent drops</h2>
          <Button
            type="button" size="sm" variant={notWorkedOnly ? "default" : "outline"}
            aria-pressed={notWorkedOnly}
            onClick={() => setNotWorkedOnly((v) => !v)}
          >
            {notWorkedOnly ? "Show all drops" : `Not worked yet${notWorked.length ? ` (${notWorked.length})` : ""}`}
          </Button>
        </div>
        {recentQuery.isError ? (
          <Card><CardContent className="p-6"><QueryState status="error" label="recent drops" error={recentQuery.error} onRetry={() => void recentQuery.refetch()} compact /></CardContent></Card>
        ) : recentQuery.isPending ? (
          <QueryState status="loading" label="recent drops" compact />
        ) : recent.length === 0 ? (
          <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">No recent drops.</CardContent></Card>
        ) : notWorkedOnly && shown.length === 0 ? (
          <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">None of the recent drops are completely untouched. Open Lead follow-up for all assigned leads that still need work.</CardContent></Card>
        ) : (
          shown.map((b) => (
            <Card key={b.bundle_id} className={cn(b.archived_at && "opacity-60")}>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">{b.name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{b.live_items} live</span>
                      {/* The question this line answers: is the pack being worked? */}
                      {b.live_items > 0 && (
                        b.worked > 0 ? (
                          <span className="text-green-400">{b.worked}/{b.live_items} worked</span>
                        ) : b.archived_at ? null : (
                          <span className="text-amber-400">untouched</span>
                        )
                      )}
                      {b.last_worked_at && <span>last touch {formatTimeAgo(b.last_worked_at)}</span>}
                      {b.sold > 0 && <span className="text-green-400">{b.sold} sold</span>}
                      {b.under_9mo > 0 && <span className="text-amber-400">{b.under_9mo} under-9mo</span>}
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <UsersIcon className="h-3 w-3" />
                        {b.holders.length === 0 ? "unassigned"
                          : b.holders.map((h) => `${h.name ?? "agent"} ${h.worked}/${b.live_items}`).join(", ")}
                      </span>
                      <span>·</span>
                      <span>{new Date(b.created_at).toLocaleDateString()}</span>
                      {b.resold && <Badge variant="outline" className="bg-green-600/15 border-green-600/40 text-green-300">sold</Badge>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <PackDetails bundle={b} />
                    <Button type="button" size="sm" variant="outline" onClick={() => exportPack(b)}><Download className="mr-1 h-4 w-4" /> Pack</Button>
                    <MarkSoldDialog bundle={b} onDone={() => {
                      queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
                      queryClient.invalidateQueries({ queryKey: ["lead-pool"] });
                      queryClient.invalidateQueries({ queryKey: ["lead-closers"] });
                    }} />
                    {!b.archived_at && (
                      <Button type="button" size="sm" variant="ghost" aria-label="Archive pack" onClick={() => archive.mutate(b.bundle_id)}><Archive className="h-4 w-4" /></Button>
                    )}
                  </div>
                </div>
                <BundleManage bundle={b} onChange={() => {
                  queryClient.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
                  queryClient.invalidateQueries({ queryKey: ["lead-pool"] });
                }} />
              </CardContent>
            </Card>
          ))
        )}
        </>
          );
        })()}
      </div>}

      {/* CALL RECORDINGS */}
      {report === "Call recordings" && <RecordingsCard />}
      </div>}
    </>
  );
}

// An empty pool is often a handed-out pool: on 2026-12-23, 1,494 of the 1,530 usable policyholder leads
// sat in packs, and the page only said to broaden the filters.
function InPacksNote({ count }: { count?: number }) {
  if (!count) return null;
  return <p>{count.toLocaleString()} matching lead{count === 1 ? " is" : "s are"} already in agents’ packs.{" "}
    <Link to={`${LEAD_MANAGER_PATH}?view=work&section=assigned`} className="inline-flex min-h-11 items-center font-medium underline">See who is holding untouched leads</Link></p>;
}

function StatTile({ label, value, accent, warn }: { label: string; value: string; accent?: boolean; warn?: boolean }) {
  return (
    <div className={cn("rounded-lg border p-3", accent ? "border-primary/40 bg-primary/5" : "border-border/60 bg-muted/20")}>
      <div className={cn("text-xl font-bold tabular-nums", warn && "text-amber-400", accent && "text-primary")}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function MarkSoldDialog({ bundle, onDone }: { bundle: RecentBundle; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [buyer, setBuyer] = useState("");
  const [price, setPrice] = useState("");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      const { data, error } = await rpc("lead_bundle_mark_sold", {
        p_bundle: bundle.bundle_id, p_sold_to: buyer.trim() || null,
        p_price_cents: price ? Math.round(Number(price) * 100) : null, p_note: null,
      });
      if (error) throw error;
      const res = data as { newly_ledgered: number };
      toast.success(`Marked sold — ${res.newly_ledgered} leads locked from resale`);
      setOpen(false); setBuyer(""); setPrice(""); onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not mark sold");
    } finally { setPending(false); }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline"><DollarSign className="mr-1 h-4 w-4" /> Sold</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Mark "{bundle.name}" sold</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Every lead in this pack gets locked in the resale ledger so it can never go out again.</p>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Sold to (optional)</Label>
            <Input value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="Buyer name" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Price (optional)</Label>
            <Input type="number" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" data-primary-action disabled={pending} onClick={submit}>{pending ? "Saving…" : "Lock as sold"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ManageItem = {
  item_id: string; name: string | null; phone_masked: string;
  tier: string | null; status: string; tags: string | null; has_recording: boolean; recordings?: number;
};

// A wedged client (stale service worker, or a network flap that left React Query
// serving a cached-empty roster) is cured by a clean reboot: drop every service
// worker and cache, then reload. Offered in the picker's empty/error states so an
// operator is never stuck staring at zero agents with no way out but a manual
// hard-refresh they shouldn't have to know to perform.
async function hardReset() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(regs.map((r) => r.unregister()));
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.allSettled(keys.map((k) => caches.delete(k)));
    }
  } finally {
    window.location.reload();
  }
}

function BundleManage({ bundle, onChange }: { bundle: RecentBundle; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ManageItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadItems() {
    const { data, error } = await rpc("lead_bundle_items_manage", { p_bundle: bundle.bundle_id });
    if (!error) setItems((data as ManageItem[]) ?? []);
  }
  function toggle() { const n = !open; setOpen(n); if (n && items === null) void loadItems(); }

  // Same shared always-alive roster as the main picker (one query key, one cache,
  // one self-heal) — rendered through the same AgentDropdown; picking a name
  // grants immediately.
  const { roster, degraded, isLoading: loadingRoster, isError: rosterFailed, refetch: retryRoster } = useAgentRoster();
  const holderIds = new Set(bundle.holders.map((h) => h.user_id));
  const candidates = roster.filter((a) => !holderIds.has(a.user_id));

  async function grant(a: AssignableAgent) {
    setBusy(true);
    try {
      const { error } = await rpc("lead_bundle_grant", { p_bundle: bundle.bundle_id, p_user: a.user_id, p_note: null });
      if (error) throw error;
      toast.success(`Also dropped to ${a.display_name}`); onChange();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not grant"); } finally { setBusy(false); }
  }
  async function revoke(userId: string, name: string | null) {
    setBusy(true);
    try {
      const { error } = await rpc("lead_bundle_revoke", { p_bundle: bundle.bundle_id, p_user: userId });
      if (error) throw error;
      toast.success(`Took back from ${name ?? "agent"}`); onChange();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not take back"); } finally { setBusy(false); }
  }
  async function removeItem(itemId: string) {
    setBusy(true);
    try {
      const { error } = await rpc("lead_bundle_remove_item", { p_item: itemId });
      if (error) throw error;
      await loadItems(); onChange();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not remove"); } finally { setBusy(false); }
  }

  return (
    <div>
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={toggle}>
        {open ? "Hide manage" : "Manage access & leads"}
      </Button>
      {open && (
        <div className="mt-2 space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Who has this pack</Label>
            <div className="flex flex-wrap gap-1.5">
              {bundle.holders.length === 0 && <span className="text-xs text-muted-foreground">No one yet.</span>}
              {bundle.holders.map((h) => (
                <Badge key={h.user_id} variant="outline" className="gap-1 py-1">
                  {h.name ?? "agent"}
                  <button type="button" disabled={busy} onClick={() => revoke(h.user_id, h.name)}
                    aria-label={`Take back from ${h.name ?? "agent"}`} className="ml-0.5 text-muted-foreground hover:text-rose-400">
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Give to another agent</Label>
              {candidates.length === 0 && roster.length > 0 ? (
                <p className="text-xs text-muted-foreground">Everyone already has this pack.</p>
              ) : (
                <AgentDropdown
                  agents={candidates}
                  degraded={degraded}
                  isLoading={loadingRoster}
                  selectedId={null}
                  onPick={(a) => void grant(a)}
                  placeholder="Add an agent to this pack…"
                  disabled={busy}
                  widthClass="w-full sm:w-72"
                />
              )}
              {roster.length === 0 && !loadingRoster && !rosterFailed && (
                <p className="text-xs text-muted-foreground">No agents are currently eligible to receive leads.</p>
              )}
              {roster.length === 0 && rosterFailed && (
                <span className="flex items-center gap-1.5 text-xs text-amber-400">
                  <AlertTriangle className="h-3 w-3" /> Could not load eligible agents.
                  <button type="button" className="underline hover:text-amber-300" onClick={() => void retryRoster()}>Retry</button>
                </span>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Leads in this pack</Label>
            {items === null ? (
              <p className="text-xs text-muted-foreground">Loading…</p>
            ) : items.length === 0 ? (
              <p className="text-xs text-muted-foreground">Empty.</p>
            ) : (
              <div className="max-h-60 overflow-y-auto rounded border border-border/50">
                {items.map((it) => (
                  <div key={it.item_id} className="flex items-center gap-2 border-b border-border/40 px-2 py-1 text-xs last:border-0">
                    <span className="flex-1 truncate">{it.name ?? "—"} <span className="font-mono text-muted-foreground">{it.phone_masked}</span></span>
                    <Badge variant="outline" className={cn("text-[10px]", TIER_STYLE[it.tier ?? "C"] ?? TIER_STYLE.C)}>{it.tier}</Badge>
                    <span className="text-muted-foreground">{it.status}</span>
                    {(it.recordings ?? 0) > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-green-400" title="Call recordings on this lead"><Mic className="h-3 w-3" />{it.recordings}</span>
                    ) : it.has_recording ? <Mic className="h-3 w-3 text-green-400" /> : null}
                    <button type="button" disabled={busy} onClick={() => removeItem(it.item_id)} aria-label="Remove lead from pack" className="text-muted-foreground hover:text-rose-400"><X className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// One tap-open list for "pick any of these" filters (states, campaigns): every choice carries the
// number of leads behind it, so a filter never has to be typed or guessed.
function MultiPick({
  label, placeholder, options, selected, onToggle, onClear,
}: {
  label: string; placeholder: string; options: Facet[]; selected: Set<string>;
  onToggle: (k: string) => void; onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const picked = Array.from(selected);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label}
          className="h-11 w-full justify-between px-3 font-normal">
          <span className={cn("truncate", picked.length === 0 && "text-muted-foreground")}>
            {picked.length === 0 ? placeholder : picked.length <= 3 ? picked.join(", ") : `${picked.length} picked`}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-60 p-0" align="start">
        <Command>
          <CommandInput aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}…`} />
          <CommandList className="max-h-72">
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {options.map((o) => (
              <CommandItem key={o.k} value={o.k} onSelect={() => onToggle(o.k)} className="min-h-11 gap-2 py-2">
                <Check className={cn("h-4 w-4 shrink-0", selected.has(o.k) ? "text-primary opacity-100" : "opacity-0")} />
                <span className="flex-1 truncate">{o.k}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{o.n.toLocaleString()}</span>
              </CommandItem>
            ))}
          </CommandList>
          {picked.length > 0 && (
            <button type="button" onClick={onClear}
              className="flex w-full items-center justify-center border-t border-border/50 px-3 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground">
              Clear {picked.length} picked
            </button>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Who is sitting on leads (Sam, 2026-11-23: "move leads out of inboxes and remove them from people
// who aren't working them ... make sure people are actually working those leads"). One row per
// person holding leads: how many they have never touched, how long the oldest has waited, when they
// last worked one. Take back returns the untouched leads to the pool (worked ones stay with them) and
// pauses the hourly top-up, which would otherwise hand them 25 more within the hour.
function HolderBoard({ onChange }: { onChange: () => void }) {
  const queryClient = useQueryClient();
  const q = useQuery<Holder[]>({
    queryKey: ["lead-holders"],
    queryFn: async () => {
      const { data, error } = await rpc("lead_holder_board");
      if (error) throw error;
      return (data as Holder[]) ?? [];
    },
    staleTime: 30_000,
  });
  const { roster, degraded, isLoading: loadingRoster } = useAgentRoster();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const rows = q.data ?? [];
  const [find, setFind] = useState("");
  const needle = find.trim().toLowerCase();
  const sitting = rows.filter((h) => h.unworked > 0 || h.paused || h.view_paused);
  const shown = needle ? rows.filter((h) => h.name.toLowerCase().includes(needle)) : everyone ? rows : sitting;
  const untouched = rows.reduce((n, h) => n + h.unworked, 0);
  // Sam 2026-12-07 (PL-LEAD-DISCIPLINE-001): one tap takes back every agent's untouched leads.
  // Sam only, server-checked by lead_pull_back_all; his own leads are never part of it.
  const sam = useSamPrivateAccess();
  const [confirmAll, setConfirmAll] = useState(false);
  const [pauseAll, setPauseAll] = useState(false);
  const otherHolders = rows.filter((h) => h.user_id !== sam.userId && h.unworked > 0);
  const othersUntouched = otherHolders.reduce((n, h) => n + h.unworked, 0);
  const done = () => { void queryClient.invalidateQueries({ queryKey: ["lead-holders"] }); onChange(); };

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    try { toast.success(await fn()); done(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "That did not go through"); }
    finally { setBusy(null); setConfirming(null); setConfirmAll(false); }
  }
  const takeBackAll = () => run("all:pull", async () => {
    const { data, error } = await rpc("lead_pull_back_all", { p_pause: pauseAll });
    if (error) throw new Error(error.message);
    const r = data as { taken: number; agents: { taken: number }[] };
    const who = r.agents.filter((a) => a.taken > 0).length;
    return `Took ${r.taken.toLocaleString()} untouched lead${r.taken === 1 ? "" : "s"} back from ${who} ${who === 1 ? "person" : "people"}. They are in the pool again.`;
  });
  const takeBack = (h: Holder) => run(`${h.user_id}:pull`, async () => {
    const { data, error } = await rpc("lead_pull_back", { p_user: h.user_id, p_pause: true });
    if (error) throw new Error(error.message);
    const n = (data as { pulled: number }).pulled;
    return `Took ${n} untouched lead${n === 1 ? "" : "s"} back from ${h.name}. They are in the pool again.`;
  });
  const moveTo = (h: Holder, to: AssignableAgent) => run(`${h.user_id}:move`, async () => {
    const { data, error } = await rpc("lead_move_unworked", { p_from: h.user_id, p_to: to.user_id, p_limit: null, p_pause: true });
    if (error) throw new Error(error.message);
    const n = (data as { moved: number }).moved;
    return `Moved ${n} lead${n === 1 ? "" : "s"} from ${h.name} to ${to.display_name}.`;
  });
  const setPaused = (h: Holder, on: boolean) => run(`${h.user_id}:hold`, async () => {
    const { error } = await rpc("lead_hold_set", { p_user: h.user_id, p_on: on, p_reason: null });
    if (error) throw new Error(error.message);
    return on ? `${h.name} gets no automatic leads until you resume them.` : `${h.name} gets automatic leads again.`;
  });
  // Sam 2026-12-08: hide every lead from someone who is not at their camera, one tap, until he resumes them.
  const setViewPaused = (h: Holder, on: boolean) => run(`${h.user_id}:view`, async () => {
    const { error } = await rpc("lead_view_pause_set", { p_user: h.user_id, p_on: on });
    if (error) throw new Error(error.message);
    return on ? `${h.name} cannot see any leads until you resume them.` : `${h.name} can see their leads again.`;
  });

  return (
    <Card data-testid="holder-board">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2"><Hourglass className="h-4 w-4 text-primary" /> Assigned leads by agent</span>
          {rows.length > 0 && (
            <Button type="button" size="sm" variant="outline" onClick={() => setEveryone((v) => !v)}>
              {everyone ? "Only people with untouched leads" : `Show everyone holding leads (${rows.length})`}
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isError ? (
          <QueryState status="error" label="who holds leads" error={q.error} onRetry={() => void q.refetch()} compact />
        ) : q.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody holds any leads right now.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {untouched.toLocaleString()} lead{untouched === 1 ? "" : "s"} handed out and never touched, across {rows.filter((h) => h.unworked > 0).length} people.
              Pause their leads hides every lead from that agent until you resume them; nothing is taken away. Use Take back for untouched leads. After 48 consecutive hours without recorded website lead work, Galaxy removes all assignments and pauses automatic drops. Use Resume to restart drops.
            </p>
            {sam.allowed && othersUntouched > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2" data-testid="take-back-all">
                {confirmAll ? (
                  <>
                    <p className="w-full text-sm">
                      Take back {othersUntouched.toLocaleString()} untouched lead{othersUntouched === 1 ? "" : "s"} from {otherHolders.length} {otherHolders.length === 1 ? "person" : "people"}?
                      Worked leads, callbacks and sales stay with them. Your own leads stay with you. Unless you pause them, the hourly top-up can hand them new leads again.
                    </p>
                    <label className="flex min-h-10 items-center gap-2 text-sm">
                      <Checkbox checked={pauseAll} onCheckedChange={(v) => setPauseAll(v === true)} disabled={busy !== null} />
                      Also pause their automatic leads
                    </label>
                    <Button type="button" size="sm" variant="destructive" disabled={busy !== null} onClick={() => void takeBackAll()}>
                      {busy === "all:pull" ? "Taking back…" : `Yes, take back ${othersUntouched.toLocaleString()}`}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirmAll(false)}>Cancel</Button>
                  </>
                ) : (
                  <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => { setPauseAll(false); setConfirmAll(true); }}>
                    <Undo2 className="mr-1 h-3.5 w-3.5" /> Take back all {othersUntouched.toLocaleString()} untouched
                  </Button>
                )}
              </div>
            )}
            <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an agent…" aria-label="Find an agent"
              className="h-11 sm:w-72" />
            {shown.length === 0 && <p className="text-sm text-muted-foreground">{needle ? "Nobody by that name holds leads." : "Everyone has touched every lead they hold."}</p>}
            {shown.map((h) => {
              const never = h.unworked > 0 && !h.last_worked_at;
              const others = roster.filter((a) => a.user_id !== h.user_id);
              return (
                <div key={h.user_id} className="space-y-2 rounded-lg border border-border/50 px-3 py-2.5" data-testid="holder-row">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {/* Sam 2026-12-09: tap the name for their dialer seat and its switch. */}
                    <button type="button" className="min-h-10 text-left text-sm font-medium underline decoration-dotted underline-offset-4 hover:text-primary"
                      aria-expanded={opened === h.user_id} data-testid="holder-name"
                      onClick={() => setOpened(opened === h.user_id ? null : h.user_id)}>{h.name}</button>
                    {h.view_paused && <Badge variant="outline" className="border-red-500/50 bg-red-500/15 text-red-300"><EyeOff className="mr-1 h-3 w-3" /> Leads hidden from them</Badge>}
                    {h.paused && !h.view_paused && <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-300">{h.pause_reason || "Automatic leads paused"}</Badge>}
                    <span className={cn("text-sm tabular-nums", h.unworked > 0 ? "font-semibold text-amber-400" : "text-muted-foreground")}>
                      {h.unworked} untouched of {h.live_leads}
                    </span>
                    {h.follow_ups > 0 && <span className="text-xs text-muted-foreground">{h.follow_ups} callbacks or appointments</span>}
                    {h.sold > 0 && <span className="text-xs text-green-400">{h.sold} sold</span>}
                    {h.recordings > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"><Mic className="h-3 w-3" />{h.recordings}</span>}
                  </div>
                  {opened === h.user_id && <DialerSeatPanel userId={h.user_id} className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2" />}
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                    {h.oldest_unworked_at && <span>oldest untouched lead given {formatTimeAgo(h.oldest_unworked_at)}</span>}
                    <span className={cn(never && "text-amber-400")}>{h.last_worked_at ? `last worked a lead ${formatTimeAgo(h.last_worked_at)}` : h.live_leads > 0 ? "has never worked a lead" : "holds no leads"}</span>
                    <span>{h.last_sign_in_at ? `signed in ${formatTimeAgo(h.last_sign_in_at)}` : "has never signed in"}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant={h.view_paused ? "default" : "destructive"} disabled={busy !== null}
                      data-testid="lead-view-pause" onClick={() => void setViewPaused(h, !h.view_paused)}>
                      {busy === `${h.user_id}:view` ? "Working…" : h.view_paused ? <><Play className="mr-1 h-3.5 w-3.5" /> Resume their leads</> : <><EyeOff className="mr-1 h-3.5 w-3.5" /> Pause their leads</>}
                    </Button>
                    {h.unworked > 0 && (confirming === h.user_id ? (
                      <>
                        <Button type="button" size="sm" variant="destructive" disabled={busy !== null} onClick={() => void takeBack(h)}>
                          {busy === `${h.user_id}:pull` ? "Taking back…" : `Yes, take back ${h.unworked}`}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirming(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => setConfirming(h.user_id)}>
                        <Undo2 className="mr-1 h-3.5 w-3.5" /> Take back {h.unworked} untouched
                      </Button>
                    ))}
                    {h.unworked > 0 && (
                      <AgentDropdown agents={others} degraded={degraded} isLoading={loadingRoster} selectedId={null}
                        onPick={(a) => void moveTo(h, a)} placeholder={`Move ${h.unworked} to another agent…`}
                        disabled={busy !== null} widthClass="w-full sm:w-64" />
                    )}
                    <Button type="button" size="sm" variant="ghost" disabled={busy !== null || Boolean(h.view_paused)} onClick={() => void setPaused(h, !h.paused)}>
                      {h.paused ? <><Play className="mr-1 h-3.5 w-3.5" /> Resume automatic leads</> : <><Pause className="mr-1 h-3.5 w-3.5" /> Pause automatic leads</>}
                    </Button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// Every recording an agent makes from a lead card, newest first, for review and training. Playback
// uses a short-lived signed link after the server rechecks the caller's authorized recording receipt.
function RecordingsCard() {
  const { user } = useAuth();
  const q = useQuery<LeadRecording[]>({
    queryKey: ["lead-recordings-recent", user?.id],
    enabled: Boolean(user),
    queryFn: async () => {
      const { data, error } = await rpc("lead_recordings_recent", { p_limit: 40 });
      if (error) throw error;
      return (data as LeadRecording[]) ?? [];
    },
    staleTime: 60_000,
  });
  const [playing, setPlaying] = useState<string | null>(null);
  const rows = q.data ?? [];
  return (
    <Card data-testid="lead-recordings">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Mic className="h-4 w-4 text-primary" /> Calls recorded from lead cards</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1.5">
        {q.isPending ? <QueryState status="loading" label="lead call recordings" compact /> : q.isError ? (
          <QueryState status="error" label="lead call recordings" error={q.error} onRetry={() => void q.refetch()} compact />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No recordings yet. Every lead in My Leads has a Record button; each recording is saved to that lead the moment it finishes and shows up here.
          </p>
        ) : (
          rows.map((r) => (
            <div key={r.id} className="rounded-lg border border-border/50 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {playing !== r.id && <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setPlaying(r.id)}>
                  <Play className="mr-1 h-3.5 w-3.5" /> Play
                </Button>}
                <span className="font-medium">{r.agent ?? "Agent"}</span>
                <span className="text-muted-foreground">with {r.lead_name ?? "a lead"}{r.state ? `, ${r.state}` : ""}</span>
                {r.tier && <Badge variant="outline" className={cn("text-[10px]", TIER_STYLE[r.tier] ?? TIER_STYLE.C)}>{r.tier === "pos" ? "POS" : r.tier === "F" ? "Fresh" : r.tier}</Badge>}
                {r.status && <span className="text-xs text-muted-foreground">{r.status.replace(/_/g, " ")}</span>}
                <span className="text-xs text-muted-foreground">{formatTimeAgo(r.created_at)}</span>
              </div>
              {r.summary && <p className="mt-1 text-xs text-muted-foreground">{r.summary}</p>}
              {playing === r.id && (
                <LeadRecordingPlayer recordingId={r.id} playOnLoad />
              )}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

function WorkFilterControls({ value, onChange }: { value: LeadWorkFilters; onChange: (value: LeadWorkFilters) => void }) {
  const set = (key: keyof LeadWorkFilters, next: string) => onChange({ ...value, [key]: next });
  const textFields: Array<[keyof LeadWorkFilters, string, string]> = [
    ["caller", "Last caller", "text"], ["sourceFile", "Source file contains", "text"],
    ["touchedAfter", "Touched on or after", "date"], ["touchedBefore", "Touched on or before", "date"],
    ["minAttempts", "Minimum attempts", "number"], ["maxAttempts", "Maximum attempts", "number"],
    ["callbackBefore", "Callback due by", "date"],
  ];
  const choices: Array<[keyof LeadWorkFilters, string, ReadonlyArray<readonly [string, string]>]> = [
    ["outcome", "Last outcome", OUTCOME_OPTIONS],
    ["sourceType", "Source type", [["CHUBB leads", "CHUBB leads"], ["pos", "Purchased POS"], ["mortgage", "Mortgage"], ["readymode", "ReadyMode"]]],
    ["hold", "Hold reason", [["ready", "Ready to assign"], ["true_dnc", "Do not call"], ["current_client", "Existing client"], ["assigned", "Already assigned"], ["resold", "Previously distributed"], ["review", "Import review"]]],
  ];
  return (
    <div className="grid gap-3 border-t border-border/60 p-4 sm:grid-cols-2 lg:grid-cols-4">
      {textFields.map(([key, label, type]) => (
        <div key={key} className="space-y-1">
          <Label htmlFor={`lead-filter-${key}`} className="text-sm text-muted-foreground">{label}</Label>
          <Input id={`lead-filter-${key}`} type={type} min={type === "number" ? 0 : undefined}
            step={type === "number" ? 1 : undefined} className="h-11" value={value[key]} onChange={(e) => set(key, e.target.value)} />
        </div>
      ))}
      {choices.map(([key, label, options]) => (
        <div key={key} className="space-y-1">
          <Label className="text-sm text-muted-foreground">{label}</Label>
          <Select value={value[key] || "__all"} onValueChange={(next) => set(key, next === "__all" ? "" : next)}>
            <SelectTrigger aria-label={label} className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="__all">All</SelectItem>
              {options.map(([v, title]) => <SelectItem key={v} value={v}>{title}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ))}
      <div className="flex items-end"><Button type="button" variant="ghost" size="sm" onClick={() => onChange({ ...EMPTY_WORK_FILTERS })}>Clear work filters</Button></div>
      <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">Date filters use Phoenix calendar days. Missing dates and unknown caller details do not match a specific filter.</p>
    </div>
  );
}

function PackDetails({ bundle }: { bundle: RecentBundle }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const q = useQuery<LeadPackRow[]>({
    queryKey: ["lead-pack-detail", bundle.bundle_id], enabled: open,
    queryFn: async () => {
      const { data, error } = await rpc("lead_bundle_export_detail", { p_bundle: bundle.bundle_id });
      if (error) throw error;
      return (data ?? []) as LeadPackRow[];
    },
  });
  const rows = (q.data ?? []).filter((row) => matchesLeadQuery(search, [row.first_name, row.last_name, row.email, row.state, row.source_file], [row.phone10]));
  const pagination = useLeadPagination(rows, JSON.stringify([bundle.bundle_id, search, open]));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button type="button" size="sm" variant="outline">Details</Button></DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{bundle.name}</DialogTitle>
          <DialogDescription>Source claims, call history and next actions travel with the lead. A reported sale does not verify an active policy. Held records are excluded from the downloadable pack.</DialogDescription>
        </DialogHeader>
        <LeadSearchField label="Search pack details" placeholder="Search name, phone, email, state or source…" value={search} onChange={setSearch} />
        {q.isError ? <QueryState status="error" label="pack details" error={q.error} onRetry={() => void q.refetch()} compact />
          : q.isLoading ? <p>Loading details…</p> : <div className="space-y-3">
            {rows.length === 0 && <div className="rounded-lg border border-dashed p-4 text-sm">
              <p>{search.trim() ? "No leads in this pack match your search." : "No lead details are available for this pack."}</p>
              {search.trim() && <Button type="button" variant="outline" className="mt-3 h-11" onClick={() => setSearch("")}>Show all pack leads</Button>}
            </div>}
            {pagination.items.map((row) => <div key={String(row.phone10)} className="rounded-lg border p-3">
              <h3 className="font-medium">{[row.first_name, row.last_name].filter(Boolean).join(" ") || row.phone10}</h3>
              <ClientAge dob={row.date_of_birth} age={row.age} />
              <dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                {LEAD_PACK_COLUMNS.filter(([key]) => !["first_name", "last_name", "age"].includes(key) && row[key] != null && row[key] !== "").map(([key, label]) => <div key={key}>
                  <dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{String(row[key])}</dd>
                </div>)}
              </dl>
            </div>)}
            <LeadPagination {...pagination} onPageChange={pagination.setPage} label="Pack details" />
          </div>}
      </DialogContent>
    </Dialog>
  );
}
