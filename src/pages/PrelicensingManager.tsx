import { useState, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { GlassCard } from "@/components/ui/glass-card";
import { QueryState } from "@/components/ui/query-state";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  GraduationCap, Phone, Mail, MessageSquare, MoreVertical, CheckCircle2,
  Clock, AlertTriangle, RefreshCw, Download, Search, XCircle,
} from "lucide-react";
import { differenceInDays, format } from "date-fns";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { contactLinkProps, phoneHref, smsHref } from "@/lib/phone";
import { RECENTLY_LICENSED_KEY, RECENTLY_LICENSED_LABEL, parseStageParam, recentlyLicensedSince } from "@/lib/licensingProgress";

/**
 * Pre-Licensing Manager
 * Every agent in pre-licensing, their stage, last update, and one-click actions.
 * Managers see their recruits; admins see everyone.
 */

const STAGES = [
  { key: "unlicensed", label: "Not Started", color: "bg-muted-foreground/50" },
  { key: "course_purchased", label: "Course Purchased", color: "bg-amber-500" },
  { key: "finished_course", label: "Course Finished", color: "bg-info" },
  { key: "test_scheduled", label: "Exam Scheduled", color: "bg-info" },
  { key: "passed_test", label: "Exam Passed", color: "bg-violet-500" },
  { key: "waiting_fingerprints", label: "Applied, Needs Fingerprints", color: "bg-purple-500" },
  { key: "fingerprints_done", label: "Fingerprints Done", color: "bg-purple-500" },
  { key: "waiting_on_license", label: "Waiting on License", color: "bg-fuchsia-500" },
  { key: "licensed", label: "Licensed ✅", color: "bg-emerald-500" },
] as const;

type StageKey = typeof STAGES[number]["key"];
// "Licensed, last 30 days" is a filter, not a stage a person can be set to: the main list leaves
// licensed people out, so without it nobody could see who just got their licence.
type StageFilter = "all" | StageKey | typeof RECENTLY_LICENSED_KEY;
const STAGE_FILTERS: readonly StageFilter[] = ["all", ...STAGES.map((s) => s.key), RECENTLY_LICENSED_KEY];

const APPLICATION_COLUMNS = "id, first_name, last_name, email, phone, state, status, license_status, license_progress, hiring_scope_at_intake, referral_source, assigned_agent_id, referral_manager_id, recruiter_id, course_purchased_at, course_started_at, exam_scheduled_at, exam_passed_at, licensed_at, last_response_at, last_contacted_at, created_at, updated_at";

function producerType(app: any): string {
  const hay = [app.hiring_scope_at_intake, app.referral_source, app.notes]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (hay.includes("owner")) return "Agency owner";
  if (hay.includes("licensed")) return "Licensed recruiter";
  return "Solo producer";
}

function nextStep(app: any): string {
  const stage = app.license_progress || "unlicensed";
  if (stage === "licensed") return "Contract and activate";
  if (stage === "waiting_on_license") return "Check state approval";
  if (stage === "fingerprints_done") return "Confirm license issue";
  if (stage === "waiting_fingerprints") return "Fingerprints";
  if (stage === "passed_test") return "Fingerprints / application";
  if (stage === "test_scheduled") return "Exam prep follow-up";
  if (stage === "finished_course") return "Schedule exam";
  if (stage === "course_purchased") return "Finish course";
  return "Send licensing instructions";
}

export default function PrelicensingManager() {
  const { user, isAdmin, isManager } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  // Home's Licensing progress card opens this page on one stage: /dashboard/prelicensing?stage=passed_test
  const [searchParams] = useSearchParams();
  const [stageFilter, setStageFilter] = useState<StageFilter>(() => parseStageParam(searchParams.get("stage"), STAGE_FILTERS) ?? "all");
  const [stuckOnly, setStuckOnly] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(100);

  const { data: currentAgentId, isLoading: currentAgentLoading } = useQuery({
    queryKey: ["prelicensing-current-agent", user?.id],
    enabled: !!user?.id && !isAdmin && isManager,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("agents")
        .select("id")
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return data?.id ?? null;
    },
  });

  const { data: apps = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ["prelicensing-apps", user?.id, currentAgentId, isAdmin, isManager],
    queryFn: async () => {
      let q = supabase
        .from("applications")
        .select(APPLICATION_COLUMNS)
        .is("terminated_at", null)
        .neq("license_status", "licensed")
        .order("updated_at", { ascending: false })
        .limit(1500); // was 500 — capped the ~640-row pipeline, undercounting the total + stage tiles

      if (!isAdmin && isManager) {
        if (!currentAgentId) return [];
        q = q.or(`assigned_agent_id.eq.${currentAgentId},referral_manager_id.eq.${currentAgentId},recruiter_id.eq.${currentAgentId}`);
      }

      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
    enabled: !!user && (isAdmin || (isManager && !currentAgentLoading)),
    staleTime: 60_000,
  });

  // People who became licensed in the last 30 days, under the same manager scope as the list above.
  // A failed read must never look like "0 newly licensed": the tile and the list both say it did not load.
  const {
    data: recentLicensed = [],
    isError: recentLicensedFailed,
    error: recentLicensedError,
    refetch: refetchRecentLicensed,
  } = useQuery({
    queryKey: ["prelicensing-recent-licensed", user?.id, currentAgentId, isAdmin, isManager],
    queryFn: async () => {
      let q = supabase
        .from("applications")
        .select(APPLICATION_COLUMNS)
        .is("terminated_at", null)
        .eq("license_status", "licensed")
        .gte("licensed_at", recentlyLicensedSince())
        .order("licensed_at", { ascending: false })
        .limit(500);

      if (!isAdmin && isManager) {
        if (!currentAgentId) return [];
        q = q.or(`assigned_agent_id.eq.${currentAgentId},referral_manager_id.eq.${currentAgentId},recruiter_id.eq.${currentAgentId}`);
      }

      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
    enabled: !!user && (isAdmin || (isManager && !currentAgentLoading)),
    staleTime: 60_000,
  });

  const showingRecentLicensed = stageFilter === RECENTLY_LICENSED_KEY;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = showingRecentLicensed ? recentLicensed : apps;
    return source.filter((a: any) => {
      if (!showingRecentLicensed && stageFilter !== "all" && (a.license_progress || "unlicensed") !== stageFilter) return false;
      if (q) {
        const hay = `${a.first_name} ${a.last_name} ${a.email} ${a.phone || ""} ${a.state || ""} ${producerType(a)} ${nextStep(a)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (stuckOnly) {
        const last = a.last_response_at || a.updated_at || a.created_at;
        if (differenceInDays(new Date(), new Date(last)) < 7) return false;
      }
      return true;
    });
  }, [apps, recentLicensed, showingRecentLicensed, search, stageFilter, stuckOnly]);

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    STAGES.forEach(s => { counts[s.key] = 0; });
    apps.forEach((a: any) => {
      const key = a.license_progress || "unlicensed";
      if (key in counts) counts[key]++;
    });
    return counts;
  }, [apps]);

  const allChecked = filtered.length > 0 && filtered.every(a => selected.has(a.id));

  function toggleOne(id: string) {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(filtered.map(a => a.id)));
  }

  async function updateStage(id: string, newStage: StageKey) {
    const patch: any = { license_progress: newStage, updated_at: new Date().toISOString() };
    if (newStage === "course_purchased" && !apps.find((a: any) => a.id === id)?.course_purchased_at) {
      patch.course_purchased_at = new Date().toISOString();
    }
    if (newStage === "test_scheduled") patch.exam_scheduled_at = new Date().toISOString();
    if (newStage === "passed_test") patch.exam_passed_at = new Date().toISOString();
    if (newStage === "fingerprints_done") {
      patch.fingerprints_submitted_at = new Date().toISOString();
      patch.fingerprint_done = true;
    }
    if (newStage === "licensed") {
      patch.license_status = "licensed";
      patch.licensed_at = new Date().toISOString();
    }

    const { error } = await supabase.from("applications").update(patch).eq("id", id);
    if (error) { toast.error(`Failed: ${error.message}`); return; }
    toast.success("Stage updated");
    qc.invalidateQueries({ queryKey: ["prelicensing-apps"] });
  }

  async function markContacted(id: string) {
    const now = new Date().toISOString();
    const { error } = await supabase.from("applications").update({
      last_contacted_at: now, last_response_at: now, updated_at: now,
    }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Marked contacted");
    qc.invalidateQueries({ queryKey: ["prelicensing-apps"] });
  }

  function bulkSMS() {
    if (selected.size === 0) return;
    const picks = apps.filter((a: any) => selected.has(a.id) && a.phone);
    if (picks.length === 0) { toast.error("No phones in selection"); return; }
    const phones = picks.map((a: any) => a.phone).join(",");
    /* contact-scheme-allow: multi-recipient blast. Google Voice has no multi-recipient deep link and smsHref() normalises ONE number, so the helper cannot express this. Still a desktop dead click, and the toast below reports success on a no-op — published by MP-405, not fixed: a real remedy is a product decision. */
    window.location.href = `sms:${phones}`;
    toast.success(`Opening SMS for ${picks.length}`);
  }

  function bulkEmail() {
    if (selected.size === 0) return;
    const picks = apps.filter((a: any) => selected.has(a.id) && a.email);
    if (picks.length === 0) { toast.error("No emails in selection"); return; }
    // Prefill the licensing-instructions template so the button does what its
    // label says instead of opening a blank compose window. Recipients go on BCC
    // so they don't see each other's addresses.
    const emails = picks.map((a: any) => a.email).join(",");
    const subject = encodeURIComponent("Your Galaxy pre-licensing next steps");
    const body = encodeURIComponent(
      "Hey,\n\nTo move forward with Galaxy you need your life insurance license. Here's the path:\n\n" +
      "1. Start your pre-licensing course (we'll send the link).\n" +
      "2. Finish the course and pass the state exam.\n" +
      "3. Watch your onboarding video once you're licensed: https://galaxyfinancial.org/welcome\n\n" +
      "Reply here if you're stuck on any step and we'll help.\n\nGalaxy Financial"
    );
    window.location.href = `mailto:?bcc=${emails}&subject=${subject}&body=${body}`;
    toast.success(`Opening licensing email for ${picks.length}`);
  }

  async function bulkSetStage(stage: StageKey) {
    if (selected.size === 0) return;
    const ids = Array.from(selected);
    const { error } = await supabase.from("applications").update({
      license_progress: stage, updated_at: new Date().toISOString(),
    }).in("id", ids);
    if (error) { toast.error(error.message); return; }
    toast.success(`${ids.length} moved to ${STAGES.find(s => s.key === stage)?.label}`);
    setSelected(new Set());
    qc.invalidateQueries({ queryKey: ["prelicensing-apps"] });
  }

  function exportCSV() {
    const rows = filtered.map((a: any) => ({
      name: `${a.first_name} ${a.last_name}`,
      email: a.email, phone: a.phone || "",
      state: a.state || "", stage: a.license_progress || "unlicensed",
      producer_type: producerType(a),
      next_step: nextStep(a),
      days_since_start: differenceInDays(new Date(), new Date(a.created_at)),
      last_update: a.last_response_at || a.updated_at,
    }));
    const header = Object.keys(rows[0] || {}).join(",");
    const body = rows.map(r => Object.values(r).map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const csv = `${header}\n${body}`;
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `prelicensing-${Date.now()}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  if (!isAdmin && !isManager) {
    return <div className="p-6 text-center text-muted-foreground">Managers and admins only.</div>;
  }

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-7xl mx-auto">
      <PageHeader
        accent="purple"
        eyebrow="Recruiting · Licensing"
        eyebrowIcon={<GraduationCap className="h-3 w-3" />}
        title="Pre-Licensing"
        subtitle={`${apps.length} agent${apps.length === 1 ? "" : "s"} in the pipeline.`}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              <RefreshCw className="h-4 w-4 mr-1" /> Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={exportCSV} disabled={filtered.length === 0}>
              <Download className="h-4 w-4 mr-1" /> Export CSV
            </Button>
          </>
        }
      />
      {isError ? (
        <GlassCard className="p-4"><QueryState status="error" label="the pre-licensing pipeline" error={error} onRetry={() => void refetch()} /></GlassCard>
      ) : (<>
      {/* Stage buckets — click to filter */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-2">
        <button
          onClick={() => setStageFilter("all")}
          className={cn(
            "p-3 rounded-lg border text-left transition",
            stageFilter === "all"
              ? "border-primary bg-primary/10"
              : "border-border/40 bg-card/50 hover:border-border",
          )}
        >
          <div className="text-2xl font-bold text-foreground">{apps.length}</div>
          <div className="text-xs text-muted-foreground">All</div>
        </button>
        {STAGES.filter(s => stageCounts[s.key] > 0).map(stage => (
          <button
            key={stage.key}
            onClick={() => setStageFilter(stage.key)}
            className={cn(
              "p-3 rounded-lg border text-left transition",
              stageFilter === stage.key
                ? "border-primary bg-primary/10"
                : "border-border/40 bg-card/50 hover:border-border",
            )}
          >
            <div className="flex items-center gap-2">
              <div className={cn("w-2 h-2 rounded-full", stage.color)} />
              <div className="text-2xl font-bold text-foreground">{stageCounts[stage.key]}</div>
            </div>
            <div className="text-xs text-muted-foreground truncate">{stage.label}</div>
          </button>
        ))}
        <button
          onClick={() => setStageFilter(RECENTLY_LICENSED_KEY)}
          className={cn(
            "p-3 rounded-lg border text-left transition",
            showingRecentLicensed
              ? "border-primary bg-primary/10"
              : "border-border/40 bg-card/50 hover:border-border",
          )}
        >
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-emerald-500" />
            <div className="text-2xl font-bold text-foreground">{recentLicensedFailed ? "–" : recentLicensed.length}</div>
          </div>
          <div className="text-xs text-muted-foreground truncate">{recentLicensedFailed ? `${RECENTLY_LICENSED_LABEL}: did not load` : RECENTLY_LICENSED_LABEL}</div>
        </button>
      </div>

      {/* Filters row */}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search name, email, phone, state…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={stuckOnly} onCheckedChange={v => setStuckOnly(!!v)} />
          Stuck 7+ days only
        </label>
      </div>

      {/* Bulk action bar */}
      {selected.size > 0 && (
        <GlassCard className="p-3 flex flex-wrap items-center gap-2 border-primary/40">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <div className="h-4 w-px bg-border mx-1" />
          <Button size="sm" variant="outline" onClick={bulkSMS}>
            <MessageSquare className="h-3.5 w-3.5 mr-1" /> SMS All
          </Button>
          <Button size="sm" variant="outline" onClick={bulkEmail}>
            <Mail className="h-3.5 w-3.5 mr-1" /> Send Licensing Instructions
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                Set Stage <MoreVertical className="h-3.5 w-3.5 ml-1" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {STAGES.map(s => (
                <DropdownMenuItem key={s.key} onClick={() => bulkSetStage(s.key)}>
                  {s.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </GlassCard>
      )}

      {/* List */}
      {isLoading ? (
        <GlassCard className="p-8 text-center text-muted-foreground">Loading…</GlassCard>
      ) : showingRecentLicensed && recentLicensedFailed ? (
        <GlassCard className="p-4">
          <QueryState status="error" label="the newly licensed list" error={recentLicensedError} onRetry={() => void refetchRecentLicensed()} />
        </GlassCard>
      ) : filtered.length === 0 ? (
        <GlassCard className="p-8 text-center">
          <CheckCircle2 className="h-8 w-8 mx-auto mb-2 text-emerald-400" />
          <p className="text-muted-foreground">No applicants match these filters.</p>
        </GlassCard>
      ) : (
        <GlassCard className="p-0 overflow-hidden">
          <div className="p-3 border-b border-border/40 bg-muted/30 flex items-center gap-3">
            <Checkbox checked={allChecked} onCheckedChange={toggleAll} />
            <span className="text-xs text-muted-foreground font-medium">
              {filtered.length} applicant{filtered.length === 1 ? "" : "s"}
            </span>
          </div>
          <div className="divide-y divide-border/30">
            {filtered.slice(0, visibleCount).map((a: any) => {
              const stageKey = (a.license_progress || "unlicensed") as StageKey;
              const stage = STAGES.find(s => s.key === stageKey) || STAGES[0];
              const daysSinceUpdate = differenceInDays(
                new Date(),
                new Date(a.last_response_at || a.updated_at || a.created_at),
              );
              const stuck = daysSinceUpdate >= 7 && a.license_status !== "licensed";

              return (
                <div key={a.id} className="p-3 flex items-center gap-3 hover:bg-muted/20 transition">
                  <Checkbox
                    checked={selected.has(a.id)}
                    onCheckedChange={() => toggleOne(a.id)}
                  />

                  {/* Name + meta */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-foreground truncate">
                        {a.first_name} {a.last_name}
                      </span>
                      <Badge variant="outline" className="text-xs">
                        <div className={cn("w-1.5 h-1.5 rounded-full mr-1", stage.color)} />
                        {stage.label}
                      </Badge>
                      {stuck && (
                        <Badge variant="destructive" className="text-xs">
                          <AlertTriangle className="h-3 w-3 mr-0.5" /> Stuck {daysSinceUpdate}d
                        </Badge>
                      )}
                      {a.state && (
                        <span className="text-xs text-muted-foreground">{a.state}</span>
                      )}
                      <Badge variant="outline" className="text-xs bg-background/70">
                        {producerType(a)}
                      </Badge>
                    </div>
                    <div className="text-xs text-muted-foreground truncate mt-0.5">
                      {a.email}{a.phone ? ` · ${a.phone}` : ""} · Applied {format(new Date(a.created_at), "MMM d")}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground/80">
                      Next: {nextStep(a)}
                    </div>
                  </div>

                  {/* Quick actions */}
                  <div className="flex items-center gap-1">
                    {a.phone && (
                      <Button
                        size="sm" variant="ghost"
                        asChild
                        title="Call"
                      >
                        <a href={phoneHref(a.phone) ?? `tel:${a.phone}`} {...contactLinkProps(phoneHref(a.phone))}>
                          <Phone className="h-3.5 w-3.5" />
                        </a>
                      </Button>
                    )}
                    {a.phone && (
                      <Button size="sm" variant="ghost" asChild title="Text">
                        <a href={smsHref(a.phone) ?? `sms:${a.phone}`} {...contactLinkProps(smsHref(a.phone))}>
                          <MessageSquare className="h-3.5 w-3.5" />
                        </a>
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" asChild title="Email">
                      <a href={`mailto:${a.email}`}>
                        <Mail className="h-3.5 w-3.5" />
                      </a>
                    </Button>

                    {/* Stage picker */}
                    <Select
                      value={stageKey}
                      onValueChange={(v) => updateStage(a.id, v as StageKey)}
                    >
                      <SelectTrigger aria-label={`Prelicensing stage for ${[a.first_name, a.last_name].filter(Boolean).join(" ")}`} className="h-8 w-[160px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {STAGES.map(s => (
                          <SelectItem key={s.key} value={s.key} className="text-xs">
                            {s.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="ghost">
                          <MoreVertical className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => markContacted(a.id)}>
                          <Clock className="h-3.5 w-3.5 mr-2" /> Mark Contacted Today
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={async () => {
                            const { error } = await supabase
                              .from("applications")
                              .update({ is_ghosted: true, terminated_at: new Date().toISOString(), termination_reason: "ghosted" })
                              .eq("id", a.id);
                            if (error) toast.error(error.message);
                            else { toast.success("Marked ghosted"); qc.invalidateQueries({ queryKey: ["prelicensing-apps"] }); }
                          }}
                          className="text-destructive"
                        >
                          <XCircle className="h-3.5 w-3.5 mr-2" /> Mark Ghosted / Remove
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            })}
          </div>
          {filtered.length > visibleCount && (
            <div className="flex flex-wrap items-center justify-center gap-3 py-4 text-sm">
              <span className="text-muted-foreground">Showing {visibleCount.toLocaleString()} of {filtered.length.toLocaleString()}</span>
              <button type="button" onClick={() => setVisibleCount((n) => n + 200)} className="rounded-md border border-border bg-muted/40 px-4 py-1.5 font-medium text-foreground transition hover:bg-muted">Show more ({(filtered.length - visibleCount).toLocaleString()} hidden)</button>
              <button type="button" onClick={() => setVisibleCount(filtered.length)} className="rounded-md px-3 py-1.5 font-medium text-primary transition hover:underline">Show all</button>
            </div>
          )}
        </GlassCard>
      )}
      </>)}
    </div>
  );
}
