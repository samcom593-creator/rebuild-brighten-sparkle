import { useState, useMemo, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Phone, Mail, MessageSquare, MoreVertical, RefreshCw, AlertTriangle,
  Download, Search, XCircle, CheckCircle2, GripVertical,
  Star, PhoneOff, Voicemail, PhoneCall, Flame, Target, Zap,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageRange } from "@/components/ui/page-range";
import { useListSearch } from "@/hooks/useListSearch";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/useAuth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { differenceInDays, format } from "date-fns";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { PageLoadingSkeleton } from "@/components/ui/page-loading-skeleton";
import { QueryState } from "@/components/ui/query-state";
import { formatPhoneDisplay as formatPhoneDisplayLib, phoneHref, smsHref, contactLinkProps } from "@/lib/phone";

/**
 * Hiring Pipeline — drag-drop kanban + row actions on every card.
 * Every number is a button. Every card does something.
 */

const STAGES = [
  { key: "new",              label: "Applied",        color: "border-t-slate-500",  bg: "bg-slate-500/5" },
  { key: "contacted",        label: "Contacted",      color: "border-t-sky-500",    bg: "bg-info/5" },
  { key: "contracted",       label: "Contracted",     color: "border-t-indigo-500", bg: "bg-info/5" },
  { key: "course_purchased", label: "In Course",      color: "border-t-amber-500",  bg: "bg-amber-500/5" },
  { key: "finished_course",  label: "Course Done",    color: "border-t-blue-500",   bg: "bg-info/5" },
  { key: "passed_test",      label: "Exam Passed",    color: "border-t-violet-500", bg: "bg-violet-500/5" },
  { key: "licensed",         label: "Licensed",       color: "border-t-emerald-500",bg: "bg-emerald-500/5" },
] as const;

type StageKey = typeof STAGES[number]["key"];

// One-line CTA for every card, based on their stage + stage-age. Tells
// the caller exactly what to say without having to open notes or guess.
function nextAction(a: any): { text: string; urgency: "cold" | "warm" | "hot" } {
  const stageDate = a.course_purchased_at || a.contracted_at || a.contacted_at || a.created_at;
  const days = differenceInDays(new Date(), new Date(stageDate));
  const prog = a.license_progress;

  if (a.license_status === "licensed" || prog === "licensed")
    return { text: "Provision first lead + portal login", urgency: "hot" };
  if (prog === "fingerprints_done" || prog === "waiting_on_license")
    return { text: "State processing — stay warm, plan first deal", urgency: "cold" };
  if (prog === "passed_test")
    return { text: "Push fingerprints — send NIPR link today", urgency: "hot" };
  if (prog === "test_scheduled") {
    const testDate = a.test_scheduled_date ? new Date(a.test_scheduled_date) : null;
    const untilExam = testDate ? differenceInDays(testDate, new Date()) : null;
    if (untilExam !== null && untilExam <= 2) return { text: `Exam in ${untilExam}d — confidence + sleep`, urgency: "hot" };
    return { text: "Study tips · build confidence", urgency: "warm" };
  }
  if (prog === "finished_course") {
    if (days >= 7) return { text: `${days}d since finish — SCHEDULE exam now`, urgency: "hot" };
    return { text: "Book exam date this week", urgency: "warm" };
  }
  if (prog === "course_purchased") {
    if (days >= 14) return { text: `${days}d in course — losing steam, call today`, urgency: "hot" };
    if (days >= 7) return { text: "Check progress · push for exam date", urgency: "warm" };
    return { text: "Check-in: how's the studying going?", urgency: "cold" };
  }
  if (a.contracted_at) return { text: "Push into licensing course — offer to pay", urgency: "warm" };
  if (a.contacted_at || a.first_contact_attempt_at) {
    if (days >= 3) return { text: `${days}d since contact — close or release`, urgency: "hot" };
    return { text: "Confirm decision · get onto contract", urgency: "warm" };
  }
  if (days >= 2) return { text: `Applied ${days}d ago — CALL NOW`, urgency: "hot" };
  return { text: "First contact · qualify fast", urgency: "warm" };
}

type Filter = "stalled" | "has_phone" | "top_tier" | "in_licensing" | "no_contact_7d" | "uncalled" | "this_week";
type StagePages = Partial<Record<StageKey, number>>;
type HiringApplicant = Pick<Database["public"]["Tables"]["applications"]["Row"],
  "id" | "first_name" | "last_name" | "email" | "phone" | "state" | "created_at" | "referral_source"
  | "contacted_at" | "first_contact_attempt_at" | "contracted_at" | "course_purchased_at" | "exam_passed_at" | "licensed_at"
> & { stage: StageKey };
interface StagePage { rows: HiringApplicant[]; offset: number; total: number }
interface HiringPage {
  stages: Partial<Record<StageKey, StagePage>>;
  total: number;
  counts: { total: number; stalled: number; uncalled: number; thisWeek: number };
}
const PAGE_SIZE = 25;

async function fetchHiringPage(search: string, state: string, filters: readonly Filter[], pages: StagePages): Promise<HiringPage> {
  const { data, error } = await supabase.rpc("hiring_pipeline_page" as never, {
    p_search: search, p_state: state, p_filters: filters, p_pages: pages,
  } as never);
  if (error) throw error;
  if (!(data as unknown as HiringPage | null)?.stages) throw new Error("The hiring pipeline returned no page.");
  return data as unknown as HiringPage;
}

export default function HiringPipeline() {
  const { user, isAdmin, isManager } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState<StagePages>({});
  const [exporting, setExporting] = useState(false);
  const [stageToOpen, setStageToOpen] = useState<StageKey | null>(null);
  const [activeFilters, setActiveFilters] = useState<Set<Filter>>(new Set());
  const [stateFilter, setStateFilter] = useState<string>("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<StageKey | null>(null);
  // Mobile stage picker — one column visible at a time under md breakpoint
  const [mobileStage, setMobileStage] = useState<StageKey>("new");
  // View mode: "kanban" = full board, "zoom" = stage counts + top 3 hottest each
  const [viewMode, setViewMode] = useState<"kanban" | "zoom">("kanban");

  // Live updates: when ANY applications row changes, invalidate the query.
  // Means the board refreshes in real-time as agents mark progress,
  // dealers move stages, etc. No F5 required.
  useEffect(() => {
    const channel = supabase
      .channel("hiring-pipeline-live")
      .on("postgres_changes",
        { event: "*", schema: "public", table: "applications" },
        () => qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] }))
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [qc]);

  const searchTerm = useListSearch(search);
  const filters = useMemo(() => [...activeFilters].sort(), [activeFilters]);
  const scope = JSON.stringify([user?.id, isAdmin, searchTerm, stateFilter.trim(), filters]);
  const { data, isLoading, isPlaceholderData, isError, error, refetch } = useQuery({
    queryKey: ["hiring-pipeline-v2", scope, pages],
    queryFn: () => fetchHiringPage(searchTerm, stateFilter.trim(), filters, pages),
    enabled: Boolean(user?.id && (isAdmin || isManager)) && searchTerm === search.trim(),
    placeholderData: (previous, query) => query?.queryKey[1] === scope ? previous : undefined,
    staleTime: 15_000,
    refetchInterval: 300_000,
  });
  const loading = !user?.id || isLoading || searchTerm !== search.trim();
  const result = !loading && !isError ? data : undefined;
  const apps = Object.values(result?.stages ?? {}).flatMap((stage) => stage.rows);
  const counts = result?.counts;
  const totalFiltered = result?.total;
  const clearAllHiringFilters = () => {
    setSearch("");
    setActiveFilters(new Set());
    setStateFilter("");
    setPages({});
  };
  const toggleFilter = (filter: Filter) => {
    setActiveFilters((previous) => {
      const next = new Set(previous);
      if (next.has(filter)) next.delete(filter);
      else next.add(filter);
      return next;
    });
    setPages({});
  };
  const pickMetric = (filter: Filter) => {
    clearAllHiringFilters();
    setActiveFilters(new Set([filter]));
  };

  useEffect(() => {
    if (viewMode !== "kanban" || !stageToOpen || !result) return;
    document.getElementById(`col-${stageToOpen}`)?.scrollIntoView({ block: "nearest", inline: "start" });
    setStageToOpen(null);
  }, [viewMode, stageToOpen, result]);

  async function moveToStage(id: string, target: StageKey) {
    const app = apps.find((a: any) => a.id === id);
    if (!app) return;
    const patch: any = { updated_at: new Date().toISOString() };
    const now = new Date().toISOString();

    switch (target) {
      case "new":
        patch.contacted_at = null; patch.first_contact_attempt_at = null;
        patch.contracted_at = null; patch.license_progress = "unlicensed";
        break;
      case "contacted":
        if (!app.contacted_at) patch.contacted_at = now;
        if (!app.first_contact_attempt_at) patch.first_contact_attempt_at = now;
        patch.last_response_at = now;
        break;
      case "contracted":
        if (!app.contracted_at) patch.contracted_at = now;
        break;
      case "course_purchased":
        patch.license_progress = "course_purchased";
        if (!app.course_purchased_at) patch.course_purchased_at = now;
        break;
      case "finished_course":
        patch.license_progress = "finished_course";
        break;
      case "passed_test":
        patch.license_progress = "passed_test";
        if (!app.exam_passed_at) patch.exam_passed_at = now;
        break;
      case "licensed":
        patch.license_progress = "licensed";
        patch.license_status = "licensed";
        if (!app.licensed_at) patch.licensed_at = now;
        break;
    }

    const { error } = await supabase.from("applications").update(patch).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success(`Moved to ${STAGES.find(s => s.key === target)?.label}`);
    qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] });
  }

  async function markFailedTest(id: string) {
    const now = new Date().toISOString();
    const { error } = await supabase.from("applications").update({
      license_progress: "failed_test",
      updated_at: now,
    }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Marked failed test — applicant can retake");
    qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] });
  }

  async function rejectApplicant(id: string, reason: string) {
    const { error } = await supabase.from("applications").update({
      terminated_at: new Date().toISOString(),
      termination_reason: reason,
      updated_at: new Date().toISOString(),
    }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Applicant rejected");
    qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] });
  }

  async function markContacted(id: string) {
    const now = new Date().toISOString();
    const { error } = await supabase.from("applications").update({
      contacted_at: now, first_contact_attempt_at: now,
      last_contacted_at: now, last_response_at: now, updated_at: now,
    }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Marked contacted");
    qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] });
  }

  type CallOutcome = "connected" | "voicemail" | "no_answer" | "not_interested";

  async function logCallOutcome(id: string, outcome: CallOutcome) {
    const now = new Date().toISOString();
    const patch: any = {
      first_contact_attempt_at: now,
      updated_at: now,
    };
    if (outcome === "connected") {
      patch.contacted_at = now;
      patch.last_contacted_at = now;
      patch.last_response_at = now;
    } else if (outcome === "voicemail") {
      patch.last_contacted_at = now;
    } else if (outcome === "not_interested") {
      patch.terminated_at = now;
      patch.termination_reason = "not_interested";
    }
    // "no_answer" just bumps the attempt timestamp so stalled-ring recomputes
    const { error } = await supabase.from("applications").update(patch).eq("id", id);
    if (error) { toast.error(error.message); return; }
    const label: Record<CallOutcome, string> = {
      connected: "Got through — marked contacted",
      voicemail: "Voicemail logged",
      no_answer: "No answer logged",
      not_interested: "Released (not interested)",
    };
    toast.success(label[outcome]);
    qc.invalidateQueries({ queryKey: ["hiring-pipeline-v2"] });
  }

  async function exportCSV() {
    setExporting(true);
    try {
      const firstPage = await fetchHiringPage("", "", [], {});
      const applicants = new Map(Object.values(firstPage.stages).flatMap((stage) => stage.rows).map((row) => [row.id, row]));
      const lastPage = Math.max(0, ...Object.values(firstPage.stages).map((stage) => Math.ceil(stage.total / PAGE_SIZE) - 1));
      for (let page = 1; page <= lastPage; page++) {
        const stagePages = Object.fromEntries(STAGES.map(({ key }) => [key, page]));
        const next = await fetchHiringPage("", "", [], stagePages);
        for (const row of Object.values(next.stages).flatMap((stage) => stage.rows)) applicants.set(row.id, row);
      }
      if (applicants.size !== firstPage.counts.total) throw new Error("The pipeline changed during export.");
      const ordered = [...applicants.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
      const rows = ordered.map((a) => ({
        name: `${a.first_name} ${a.last_name}`, email: a.email, phone: a.phone || "",
        state: a.state || "", stage: a.stage, applied: format(new Date(a.created_at), "yyyy-MM-dd"),
        days_in_pipeline: differenceInDays(new Date(), new Date(a.created_at)), source: a.referral_source || "direct",
      }));
      if (rows.length === 0) { toast.error("No applicants to export"); return; }
      const header = Object.keys(rows[0]).join(",");
      const body = rows.map(r => Object.values(r).map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([`${header}\n${body}`], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `hiring-pipeline-${Date.now()}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("The applicant export could not be completed. Please retry.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="min-h-screen bg-background p-4 md:p-6 space-y-4 max-w-[1680px] mx-auto ops-surface ops-fade-in">
      <PageHeader
        accent="cyan"
        eyebrow="Recruiting command"
        eyebrowIcon={<Target className="h-3 w-3" />}
        title="Hiring Pipeline"
        subtitle="Work the hottest applicants first, move them by drag-and-drop, and log every contact from the card."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-md border border-border/60 bg-background/80 p-0.5 text-xs shadow-sm">
              <button
                onClick={() => setViewMode("kanban")}
                className={cn("px-3 py-1.5 rounded font-semibold transition", viewMode === "kanban" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                Board
              </button>
              <button
                onClick={() => { setPages({}); setViewMode("zoom"); }}
                className={cn("px-3 py-1.5 rounded font-semibold transition", viewMode === "zoom" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                Overview
              </button>
            </div>
            <Button variant="outline" size="sm" onClick={() => refetch()} className="bg-background/80">
              <RefreshCw className="h-4 w-4 mr-1" /> Refresh
            </Button>
            <Button variant="outline" size="sm" disabled={exporting || !counts?.total} onClick={() => void exportCSV()} className="bg-background/80">
              <Download className="h-4 w-4 mr-1" /> {exporting ? "Exporting…" : "Export all"}
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MetricTile label="Total in Pipeline" value={counts?.total} onClick={clearAllHiringFilters} />
        <MetricTile label="New This Week" value={counts?.thisWeek} hint="Applied in the last 7 days" onClick={() => pickMetric("this_week")} />
        <MetricTile label="Uncalled 24h+" value={counts?.uncalled} danger={Boolean(counts?.uncalled)} onClick={() => pickMetric("uncalled")} />
        <MetricTile label="Stalled 7+ Days" value={counts?.stalled} danger={Boolean(counts?.stalled)} onClick={() => pickMetric("stalled")} />
      </div>

      {/* Search + filter pills */}
      <div className="rounded-lg border border-border/60 bg-card/80 p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[240px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search name, email, phone, state…"
              value={search}
              aria-label="Search hiring applicants"
              onChange={e => { setSearch(e.target.value); setPages({}); }}
              className="pl-9 bg-background"
            />
          </div>

          <FilterPill
            active={activeFilters.has("stalled")}
            onToggle={() => toggleFilter("stalled")}
            icon={<AlertTriangle className="h-3 w-3" />} label="Stalled 7d+" danger
          />
          <FilterPill
            active={activeFilters.has("has_phone")}
            onToggle={() => toggleFilter("has_phone")}
            icon={<Phone className="h-3 w-3" />} label="Has phone"
          />
          <FilterPill
            active={activeFilters.has("top_tier")}
            onToggle={() => toggleFilter("top_tier")}
            icon={<Star className="h-3 w-3" />} label="Tier A+B"
          />
          <FilterPill
            active={activeFilters.has("in_licensing")}
            onToggle={() => toggleFilter("in_licensing")}
            icon={<Target className="h-3 w-3" />} label="In licensing"
          />
          <FilterPill
            active={activeFilters.has("no_contact_7d")}
            onToggle={() => toggleFilter("no_contact_7d")}
            icon={<PhoneOff className="h-3 w-3" />} label="No contact 7d+" danger
          />
          <Input
            placeholder="State (e.g. TX)"
            value={stateFilter}
            aria-label="Filter hiring applicants by state"
            onChange={e => { setStateFilter(e.target.value); setPages({}); }}
            className="w-28 h-8 text-xs uppercase"
            maxLength={2}
          />
          {activeFilters.has("uncalled") && <FilterPill active onToggle={() => toggleFilter("uncalled")} icon={<Phone className="h-3 w-3" />} label="Uncalled 24h+" />}
          {activeFilters.has("this_week") && <FilterPill active onToggle={() => toggleFilter("this_week")} icon={<Target className="h-3 w-3" />} label="New this week" />}
          {(activeFilters.size > 0 || stateFilter || search) && (
            <button
              onClick={clearAllHiringFilters}
              className="text-xs text-muted-foreground hover:text-foreground underline"
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      {loading ? <PageLoadingSkeleton variant="dashboard" /> : isError ? (
        <QueryState status="error" label="the hiring pipeline" error={error} onRetry={() => void refetch()} />
      ) : totalFiltered === 0 ? (
        <div className="rounded-lg border border-border/60 bg-card/80 p-5 text-center">
          <p className="text-sm font-semibold">{counts?.total ? "No applicants match these filters." : "No active applicants in your scope."}</p>
          {Boolean(counts?.total) && <Button variant="ghost" size="sm" onClick={clearAllHiringFilters}>Clear all filters</Button>}
        </div>
      ) : result && (
      <>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {result.total.toLocaleString()} matching · {result.counts.total.toLocaleString()} active applicants in your scope
      </p>
      {/* Mobile stage picker — pill row, tap to switch the visible column. */}
      <div className="md:hidden overflow-x-auto -mx-4 px-4 pb-1">
        <div className="flex gap-1.5 min-w-max">
          {STAGES.map(stage => (
            <button
              key={stage.key}
              onClick={() => setMobileStage(stage.key)}
              className={cn(
                "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-medium whitespace-nowrap transition",
                mobileStage === stage.key
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border/50 text-muted-foreground bg-card hover:text-foreground",
              )}
            >
              <span>{stage.label}</span>
              <span className={cn(
                "text-[11px] font-bold px-1.5 py-0.5 rounded-full",
                mobileStage === stage.key ? "bg-primary-foreground/20" : "bg-muted",
              )}>
                {result.stages[stage.key]?.total ?? 0}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Zoom-out view — every stage as a tile w/ top 3 hottest names */}
      {viewMode === "zoom" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {STAGES.map(stage => {
            const page = result.stages[stage.key];
            const items = page?.rows ?? [];
            const total = page?.total ?? 0;
            const top3 = items.slice(0, 3);
            return (
              <motion.div
                key={stage.key}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                whileHover={{ y: -2 }}
                className={cn("rounded-lg border border-border/60 border-t-4 bg-card p-3 shadow-sm", stage.color)}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="font-semibold text-sm">{stage.label}</span>
                  <Badge variant="outline" className="text-xs">{total}</Badge>
                </div>
                {items.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border/70 bg-muted/30 p-3 text-xs text-muted-foreground">No applicants in this stage.</p>
                ) : (
                  <ul className="space-y-1">
                    {top3.map((a: any) => {
                      const days = differenceInDays(new Date(), new Date(a.last_response_at || a.updated_at || a.created_at));
                      return (
                        <li key={a.id} className="flex items-center justify-between text-xs">
                          <span className="font-medium truncate">{a.first_name} {a.last_name}</span>
                          <span className={cn("text-[11px] tabular-nums shrink-0 ml-2", days >= 7 ? "text-destructive" : "text-muted-foreground")}>
                            {days}d
                          </span>
                        </li>
                      );
                    })}
                    {total > 3 && (
                      <li className="text-[11px] text-muted-foreground/70 pt-1">
                        +{total - 3} more
                      </li>
                    )}
                  </ul>
                )}
                <button
                  onClick={() => { setMobileStage(stage.key); setStageToOpen(stage.key); setViewMode("kanban"); }}
                  className="mt-2 text-[11px] text-primary hover:underline"
                >
                  open stage →
                </button>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Kanban — horizontal scroll on md+, mobile shows one column full width */}
      {viewMode === "kanban" && (
      <div className="md:overflow-x-auto pb-2 md:-mx-4 md:px-4 md:mx-0">
        <div className="flex flex-col md:grid md:grid-flow-col md:auto-cols-[300px] gap-3">
        {STAGES.map(stage => {
          const page = result.stages[stage.key];
          const items = page?.rows ?? [];
          const total = page?.total ?? 0;
          const isDragTarget = dragOver === stage.key;
          const hiddenOnMobile = mobileStage !== stage.key;
          return (
            <div
              key={stage.key}
              id={`col-${stage.key}`}
              className={cn(
                "rounded-lg border border-border/70 border-t-4 flex flex-col min-h-[400px] bg-card shadow-sm",
                hiddenOnMobile && "hidden md:flex",
                stage.color,
                isDragTarget ? "bg-primary/10 ring-2 ring-primary" : stage.bg,
              )}
              onDragOver={e => { e.preventDefault(); setDragOver(stage.key); }}
              onDragLeave={() => setDragOver(prev => prev === stage.key ? null : prev)}
              onDrop={e => {
                e.preventDefault();
                setDragOver(null);
                if (dragId) moveToStage(dragId, stage.key);
                setDragId(null);
              }}
            >
              <div className="p-3 border-b border-border/50 flex items-center justify-between bg-background/70 rounded-t-lg">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm text-foreground">{stage.label}</span>
                  <Badge variant="outline" className="text-xs">{total}</Badge>
                </div>
                <GripVertical className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="flex-1 p-2 space-y-2 overflow-y-auto max-h-[70vh]">
                {items.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border/70 bg-background/60 px-3 py-8 text-center text-xs text-muted-foreground">
                    No applicants here. Drop a card to update this stage.
                  </div>
                ) : (
                  <>
                    {items.map((a) => (
                      <ApplicantCard
                        key={a.id}
                        app={a}
                        dragging={dragId === a.id}
                        onDragStart={() => setDragId(a.id)}
                        onDragEnd={() => setDragId(null)}
                        onMoveToStage={(s) => moveToStage(a.id, s)}
                        onMarkContacted={() => markContacted(a.id)}
                        onReject={(reason) => rejectApplicant(a.id, reason)}
                        onMarkFailed={() => markFailedTest(a.id)}
                        onLogCall={(outcome) => logCallOutcome(a.id, outcome)}
                      />
                    ))}
                    {page && <PageRange offset={page.offset} shown={items.length} total={total} label={`${stage.label} applicants`} pending={isPlaceholderData}
                      onPrevious={() => setPages((previous) => ({ ...previous, [stage.key]: page.offset / PAGE_SIZE - 1 }))}
                      onNext={() => setPages((previous) => ({ ...previous, [stage.key]: page.offset / PAGE_SIZE + 1 }))} />}
                  </>
                )}
              </div>
            </div>
          );
        })}
        </div>
      </div>
      )}
      </>
      )}
    </div>
  );
}

/* ---------- Small components ---------- */

function FilterPill({
  active, onToggle, icon, label, danger,
}: { active: boolean; onToggle: () => void; icon: React.ReactNode; label: string; danger?: boolean }) {
  return (
    <button
      onClick={onToggle}
      className={cn(
        "inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[12px] font-medium transition",
        active
          ? (danger
              ? "bg-destructive/15 border-destructive/40 text-destructive"
              : "bg-primary/15 border-primary/40 text-primary")
          : "border-border/40 bg-transparent text-muted-foreground hover:border-border hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function MetricTile({
  label, value, danger, hint, onClick,
}: { label: string; value: number | undefined; danger?: boolean; hint?: string; onClick: () => void }) {
  return (
    <motion.button
      whileHover={{ y: -2 }}
      whileTap={{ scale: 0.99 }}
      onClick={onClick}
      disabled={value === undefined}
      className={cn(
        "text-left p-3 rounded-lg border shadow-sm transition",
        danger
          ? "border-destructive/40 bg-destructive/10 hover:border-destructive"
          : "border-border/60 bg-card hover:border-primary/50",
      )}
    >
      <div className="flex items-center gap-2">
        {danger && <AlertTriangle className="h-4 w-4 text-destructive" />}
        <span className={cn("text-2xl font-bold tabular-nums", danger ? "text-destructive" : "text-foreground")}>
          {value?.toLocaleString() ?? "…"}
        </span>
      </div>
      <div className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      {hint && <div className="mt-0.5 text-[11px] text-muted-foreground/80">{hint}</div>}
    </motion.button>
  );
}

function formatPhone(raw: string | null | undefined): string {
  if (!raw) return "";
  return formatPhoneDisplayLib(String(raw));
}

function ApplicantCard({
  app, dragging, onDragStart, onDragEnd, onMoveToStage, onMarkContacted, onReject, onLogCall, onMarkFailed,
}: {
  app: any;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMoveToStage: (s: StageKey) => void;
  onMarkContacted: () => void;
  onReject: (reason: string) => void;
  onLogCall: (outcome: "connected" | "voicemail" | "no_answer" | "not_interested") => void;
  onMarkFailed?: () => void;
}) {
  const lastActivity = app.last_response_at || app.updated_at || app.created_at;
  const days = differenceInDays(new Date(), new Date(lastActivity));
  const stalled = days >= 7;
  const veryStalled = days >= 14;
  const cta = nextAction(app);

  const tierColor =
    app.ai_score_tier === "A" ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" :
    app.ai_score_tier === "B" ? "bg-info/15 text-info border-info/30" :
    app.ai_score_tier === "C" ? "bg-amber-500/15 text-amber-400 border-amber-500/30" :
    app.ai_score_tier === "D" ? "bg-slate-500/15 text-muted-foreground border-slate-500/30" : "";

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      whileHover={{ y: -1 }}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={cn(
        "group rounded-lg bg-background border p-3 cursor-grab active:cursor-grabbing transition shadow-sm",
        "hover:border-primary/50 hover:shadow-md",
        "border-border/70",
        dragging && "opacity-40",
        veryStalled && "ring-2 ring-destructive/50 border-destructive/30",
        stalled && !veryStalled && "ring-1 ring-amber-500/40 border-amber-500/30",
      )}
    >
      {/* Name + tier (always visible, bigger) */}
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-sm text-foreground truncate leading-tight">
            {app.first_name} {app.last_name}
          </div>
          <div className="text-[12px] text-muted-foreground mt-0.5 flex items-center gap-1.5">
            <span>{app.state || "??"}</span>
            <span>·</span>
            <span>applied {format(new Date(app.created_at), "MMM d")}</span>
          </div>
        </div>
        {app.ai_score_tier && (
          <span className={cn("shrink-0 text-[11px] font-bold px-1.5 py-0.5 rounded border", tierColor)}>
            {app.ai_score_tier}
          </span>
        )}
      </div>

      {/* Stalled badge - always visible when >= 7 days */}
      {stalled && (
        <div className={cn(
          "text-[11px] font-semibold px-1.5 py-0.5 rounded mb-2 inline-flex items-center gap-1",
          veryStalled ? "bg-destructive/20 text-destructive" : "bg-amber-500/20 text-amber-500"
        )}>
          <AlertTriangle className="h-3 w-3" /> Stalled {days}d
        </div>
      )}

      {/* Phone (prominent, click-to-call) — always visible */}
      {app.phone && (
        <a
          href={phoneHref(app.phone) ?? `tel:${app.phone}`}
          {...contactLinkProps(phoneHref(app.phone))}
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-1.5 bg-primary/10 hover:bg-primary/20 text-primary rounded-md px-2 py-1.5 mb-1.5 text-sm font-mono font-semibold tracking-tight transition"
        >
          <Phone className="h-3.5 w-3.5" /> {formatPhone(app.phone)}
        </a>
      )}

      {/* Email (smaller, click-to-mail) — always visible */}
      {app.email && (
        <a
          href={`mailto:${app.email}`}
          onClick={(e) => e.stopPropagation()}
          className="block text-[12px] text-muted-foreground hover:text-primary truncate mb-2"
          title={app.email}
        >
          <Mail className="mr-1 inline h-3 w-3" />{app.email}
        </a>
      )}

      {/* Next-action badge — tells the caller exactly what to say */}
      <div
        className={cn(
          "flex items-start gap-1.5 rounded-md px-2 py-1.5 mb-2 text-[12px] leading-snug",
          cta.urgency === "hot"  && "bg-destructive/10 text-destructive border border-destructive/30",
          cta.urgency === "warm" && "bg-amber-500/10 text-amber-500 border border-amber-500/30",
          cta.urgency === "cold" && "bg-muted text-muted-foreground border border-border/40",
        )}
      >
        {cta.urgency === "hot" ? <Flame className="h-3 w-3 mt-0.5 shrink-0" /> :
         cta.urgency === "warm" ? <Zap className="h-3 w-3 mt-0.5 shrink-0" /> :
         <Target className="h-3 w-3 mt-0.5 shrink-0" />}
        <span className="font-medium">{cta.text}</span>
      </div>

      {/* Always-visible action row: Call (with outcome logger) + Text + More */}
      <div className="flex items-center gap-1 pt-2 border-t border-border/50">
        {app.phone && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm" variant="default"
                className="flex-1 h-7 text-[12px]"
                onClick={(e) => e.stopPropagation()}
              >
                <PhoneCall className="h-3 w-3 mr-1" /> Call
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuItem asChild>
                <a href={phoneHref(app.phone) ?? `tel:${app.phone}`} {...contactLinkProps(phoneHref(app.phone))} className="cursor-pointer">
                  <Phone className="h-3.5 w-3.5 mr-2" /> Dial now ({formatPhone(app.phone)})
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onLogCall("connected")}>
                <CheckCircle2 className="h-3.5 w-3.5 mr-2 text-emerald-500" /> Got through
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onLogCall("voicemail")}>
                <Voicemail className="h-3.5 w-3.5 mr-2 text-info" /> Left voicemail
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onLogCall("no_answer")}>
                <PhoneOff className="h-3.5 w-3.5 mr-2 text-muted-foreground" /> No answer
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                onClick={() => onLogCall("not_interested")}
              >
                <XCircle className="h-3.5 w-3.5 mr-2" /> Not interested · release
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {app.phone && (
          <Button
            size="sm" variant="outline"
            className="h-7 px-2 text-[12px]"
            asChild
            onClick={(e) => e.stopPropagation()}
            title="Text"
          >
            <a href={smsHref(app.phone) ?? `sms:${app.phone}`} {...contactLinkProps(smsHref(app.phone))}><MessageSquare className="h-3 w-3" /></a>
          </Button>
        )}
        <Button
          size="sm" variant="outline"
          className="h-7 px-2 text-[12px]"
          onClick={(e) => { e.stopPropagation(); onMarkContacted(); }}
          title="Mark contacted"
        >
          <CheckCircle2 className="h-3 w-3" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm" variant="outline"
              className="h-7 px-2"
              onClick={(e) => e.stopPropagation()}
            >
              <MoreVertical className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={onMarkContacted}>
              <CheckCircle2 className="h-3.5 w-3.5 mr-2" /> Mark Contacted
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {STAGES.map(s => (
              <DropdownMenuItem key={s.key} onClick={() => onMoveToStage(s.key)}>
                Move to {s.label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onClick={() => onReject("not_qualified")}
            >
              <XCircle className="h-3.5 w-3.5 mr-2" /> Reject · Not Qualified
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive"
              onClick={() => onReject("ghosted")}
            >
              <XCircle className="h-3.5 w-3.5 mr-2" /> Reject · Ghosted
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive"
              onClick={() => onReject("not_interested")}
            >
              <XCircle className="h-3.5 w-3.5 mr-2" /> Reject · Not Interested
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-amber-500"
              onClick={() => onMarkFailed?.()}
            >
              <XCircle className="h-3.5 w-3.5 mr-2" /> Failed Test (retake)
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive"
              onClick={() => onReject("fired")}
            >
              <XCircle className="h-3.5 w-3.5 mr-2" /> Fire · Terminate
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </motion.div>
  );
}
