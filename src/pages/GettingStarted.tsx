import { Link } from "react-router-dom";
import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Rocket, Clock, AlertCircle, Search, Phone, MessageSquare, Mail, CheckCircle2, Circle,
} from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { PageLoadingSkeleton } from "@/components/ui/page-loading-skeleton";
import { QueryState } from "@/components/ui/query-state";
import { contactLinkProps, phoneHref, smsHref } from "@/lib/phone";

import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";
type Stage =
  | "signed_up"
  | "onboarding"
  | "licensing"
  | "contracting"
  | "field_training"
  | "producing"
  | "inactive";

const STAGE_META: Record<Stage, { label: string; color: string; order: number }> = {
  signed_up: { label: "Signed Up", color: "bg-muted/60 text-muted-foreground border-border", order: 1 },
  onboarding: { label: "Onboarding", color: "bg-info/20 text-info border-info/30", order: 2 },
  licensing: { label: "Licensing", color: "bg-amber-500/20 text-amber-400 border-amber-500/30", order: 3 },
  contracting: { label: "Contracting", color: "bg-violet-500/20 text-violet-400 border-violet-500/30", order: 4 },
  field_training: { label: "Field Training", color: "bg-muted/60 text-foreground border-info/30", order: 5 },
  producing: { label: "Producing", color: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30", order: 6 },
  inactive: { label: "Inactive", color: "bg-red-500/20 text-red-400 border-red-500/30", order: 99 },
};

const TEAM_CONFIRMED_STEPS = new Set(["contracted_ahl_sent", "contracted_ethos_sent", "contracted_chubb_sent"]);

const CHECKLIST_STEPS = [
  // key kept for stored progress continuity. This is the onboarding briefing Resources and the first-login steps
  // call the welcome video (/welcome); it used to open the public recruiting film at /vsl.
  { key: "watched_welcome_video", label: "Watched the welcome briefing", stage: "signed_up", href: ONBOARDING_VIDEO.path },
  { key: "completed_profile", label: "Completed profile", stage: "signed_up", href: "/dashboard/profile" },
  // MP-342: this task named itself and offered no way to do it. New hires
  // reported they could not find the Discord; the invites were live the whole
  // time but existed only inside one email. settingKey resolves the real URL
  // at render so the link can never drift from what the onboarding email sends.
  // key kept for stored progress continuity; the step is Slack-only (Discord left the journey 2026-10-05).
  { key: "joined_discord", label: "Joined the team Slack and Discord", stage: "onboarding", settingKey: "community" },
  { key: "added_phone_number", label: "Added phone number", stage: "onboarding", href: "/dashboard/profile" },
  { key: "uploaded_id", label: "Uploaded ID", stage: "onboarding", href: "/dashboard/profile" },
  { key: "signed_ica", label: "Signed contract", stage: "onboarding", href: CONTRACTING_PROFILE_PATH },
  { key: "scheduled_license_test", label: "Scheduled license test", stage: "licensing", href: "/get-licensed#licensing-actions" },
  { key: "submitted_fingerprints", label: "Submitted fingerprints", stage: "licensing", href: "/get-licensed#licensing-actions" },
  { key: "passed_license_test", label: "Passed license test", stage: "licensing", href: "/get-licensed#licensing-actions" },
  { key: "received_license", label: "Received state license", stage: "licensing", href: "/get-licensed#licensing-actions" },
  // Carrier-specific contracting bubbles (Sam, 2026-11-10). The AHL pair hides for
  // agents whose upline chain roots in OB's or Chudi's hierarchy — those lineups
  // don't carry American Home Life (carrier_hierarchy_exemptions + api_my_ahl_exempt()
  // own that mapping). contracted_with_carriers stays in the DB for stored history.
  { key: "completed_ahl_onboarding", label: "Completed American Home Life onboarding", stage: "contracting", href: CONTRACTING_PROFILE_PATH, ahlExemptible: true },
  { key: "contracted_ahl_sent", label: "American Home Life contracting sent out", stage: "contracting", href: CONTRACTING_PROFILE_PATH, ahlExemptible: true },
  { key: "contracted_ethos_sent", label: "Ethos contracting sent out", stage: "contracting", href: CONTRACTING_PROFILE_PATH },
  { key: "contracted_chubb_sent", label: "Chubb contracting sent out", stage: "contracting", href: CONTRACTING_PROFILE_PATH },
  { key: "completed_first_training", label: "Completed first training", stage: "field_training", href: "/dashboard/training/sales-course" },
  { key: "made_first_prospect_call", label: "Made first prospect call", stage: "field_training", href: "/dashboard/call-center" },
  { key: "ran_first_appointment", label: "Ran first appointment", stage: "field_training", href: "/dashboard/call-lab" },
  { key: "closed_first_deal", label: "Closed first deal", stage: "producing", href: "/dashboard/agent-pipeline" },
] as const;

// MP-WIB-SELECT-STAR-PAYDOWN: the admin/manager board reads EVERY row (237 today
// and grow-forever); the old select("*") pulled all 30 columns to render ~22. The
// 8 extras are never shown — stage_entered_at, stalled_alert_sent_at, created_at,
// updated_at, joined_whatsapp, contracted_with_carriers,
// contracting_stalled_alerted_at, and the free-text `notes` column (internal
// onboarding notes) that this page never renders. Project to exactly what the UI
// reads, built FROM the checklist so the two can't drift: add a step above and its
// column joins the select automatically. The agent self-view (row-scoped by
// agent_id) shares this query and the same key set, so it stays correct too.
const PROGRESS_COLUMNS = [
  "id",
  "agent_id",
  "current_stage",
  "last_activity_at",
  ...CHECKLIST_STEPS.map((s) => s.key),
].join(", ");

// WP6 (2026-11-10): the facts the system already records, from the own-row RPC
// public.my_activation_state(). Nothing wrote these checkboxes automatically
// (completed_profile 1 of 233 rows, received_license 1 while 180 were licensed),
// so the self-view showed licensed agents with a complete profile as undone.
// A fact ticks its step and cannot be unticked; the checkbox stays a manual
// override for everything else.
type ActivationFacts = {
  license_status: string | null;
  profile_complete: boolean | null;
  has_phone: boolean | null;
  required_passed: number | null;
  required_total: number | null;
  required_training_complete: boolean | null;
  contracting_done: boolean | null;
  contracting_profile_submitted: boolean | null;
  onboarding_call_booked: boolean | null;
  onboarding_call_at: string | null;
  onboarding_booking_url: string | null;
  first_deal_at: string | null;
};

const FACT_FOR_STEP: Partial<Record<string, (f: ActivationFacts) => boolean>> = {
  completed_profile: (f) => Boolean(f.profile_complete),
  added_phone_number: (f) => Boolean(f.has_phone),
  received_license: (f) => f.license_status === "licensed",
  completed_first_training: (f) => (f.required_passed ?? 0) > 0,
  closed_first_deal: (f) => Boolean(f.first_deal_at),
};

interface ProgressRow {
  id: string;
  agent_id: string;
  current_stage: Stage;
  stage_entered_at: string;
  last_activity_at: string;
  stalled_alert_sent_at: string | null;
  [key: string]: any;
}

interface AgentData {
  id: string;
  display_name: string;
  email?: string;
  phone?: string;
  avatar_url?: string;
  is_deactivated: boolean;
}

export default function GettingStarted() {
  const { user, isAdmin, isManager } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState<Stage | "all" | "stalled">("all");
  const canViewAll = isAdmin || isManager;

  // MP-342: the real invite URLs, read from the same system_settings keys the
  // onboarding email sends, so the checklist link and the emailed link cannot
  // drift apart. Non-admins can read these: the RLS policy on system_settings
  // filters anything matching secret|token|cookie|password|_key.
  const { data: communityLinks } = useQuery({
    queryKey: ["community-invite-links"],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await supabase.from("system_settings").select("key,value")
        .in("key", ["discord_invite_url", "slack_community_invite_url"]);
      const map = new Map((data ?? []).map((r) => [r.key as string, String(r.value ?? "").trim()]));
      return {
        slack: map.get("slack_community_invite_url") ?? "",
        discord: map.get("discord_invite_url") ?? "",
      };
    },
  });

  const { data: myAgentId, isLoading: myAgentIdLoading } = useQuery({
    queryKey: ["my-agent-id-gs", user?.id],
    queryFn: async () => {
      if (!user?.id) return null;
      const { data } = await supabase.from("agents").select("id").eq("user_id", user.id).maybeSingle();
      return data?.id ?? null;
    },
    enabled: !!user?.id,
  });

  // Hierarchies that don't carry American Home Life (OB / Chudi) skip the AHL bubbles.
  const { data: ahlExempt } = useQuery({
    queryKey: ["ahl-exempt", user?.id],
    enabled: !!user?.id && !canViewAll,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await supabase.rpc("api_my_ahl_exempt");
      return data === true;
    },
  });

  const { data: facts } = useQuery({
    queryKey: ["my-activation-state", user?.id],
    enabled: !!user?.id && !canViewAll,
    staleTime: 60_000,
    queryFn: async (): Promise<ActivationFacts | null> => {
      // Not in the generated types yet (WP6 RPC; types are regenerated at merge).
      const client = supabase as unknown as {
        rpc: (fn: string) => Promise<{ data: unknown; error: { message?: string } | null }>;
      };
      const { data, error } = await client.rpc("my_activation_state");
      if (error) {
        console.warn("[getting-started] my_activation_state unavailable; checklist shows manual ticks only", error.message);
        return null;
      }
      return ((Array.isArray(data) ? data[0] : data) as ActivationFacts | undefined) ?? null;
    },
  });

  const { data: progressRows = [], isLoading, isError, error: progressError, refetch } = useQuery({
    queryKey: ["getting-started-progress", canViewAll, myAgentId],
    queryFn: async (): Promise<ProgressRow[]> => {
      let q = supabase.from("getting_started_progress" as any).select(PROGRESS_COLUMNS);
      if (!canViewAll && myAgentId) q = q.eq("agent_id", myAgentId);
      const { data, error } = await q.order("last_activity_at", { ascending: false });
      // A dead onboarding feed must surface as an error, never as an empty board.
      // Swallowing this made "0 agents in onboarding / nothing pending" — a quiet
      // all-clear at the exact moment a hire could be stalled with the feed down.
      if (error) throw error;
      return (data as any) ?? [];
    },
    enabled: canViewAll || !!myAgentId,
  });

  const { data: agents } = useQuery({
    queryKey: ["getting-started-agents", progressRows.map((p) => p.agent_id).join(",")],
    queryFn: async (): Promise<AgentData[]> => {
      if (progressRows.length === 0) return [];
      const { data } = await supabase
        .from("agents")
        .select(
          "id, display_name, is_deactivated, user_id, profile:profiles!agents_profile_id_fkey(full_name, email, phone, avatar_url)",
        )
        .in("id", progressRows.map((p) => p.agent_id));
      return (data || []).map((a: any) => ({
        id: a.id,
        display_name: a.profile?.full_name || a.display_name || "—",
        email: a.profile?.email,
        phone: a.profile?.phone,
        avatar_url: a.profile?.avatar_url,
        is_deactivated: a.is_deactivated,
      }));
    },
    enabled: progressRows.length > 0,
  });

  const agentMap = useMemo(() => new Map((agents ?? []).map((a) => [a.id, a])), [agents]);

  const filtered = useMemo(() => {
    const now = Date.now();
    const stalledCutoff = 5 * 24 * 3600 * 1000;
    return progressRows.filter((p) => {
      const agent = agentMap.get(p.agent_id);
      if (!agent || agent.is_deactivated) return false;
      if (stageFilter === "stalled") {
        const lastActivity = new Date(p.last_activity_at).getTime();
        return (
          now - lastActivity > stalledCutoff &&
          p.current_stage !== "producing" &&
          p.current_stage !== "inactive"
        );
      }
      if (stageFilter !== "all" && p.current_stage !== stageFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        return (
          agent.display_name.toLowerCase().includes(q) ||
          agent.email?.toLowerCase().includes(q) ||
          agent.phone?.includes(q)
        );
      }
      return true;
    });
  }, [progressRows, agentMap, stageFilter, search]);

  const stats = useMemo(() => {
    const result: Record<string, number> = { total: progressRows.length, stalled: 0 };
    Object.keys(STAGE_META).forEach((s) => (result[s] = 0));
    const now = Date.now();
    const stalledCutoff = 5 * 24 * 3600 * 1000;
    for (const p of progressRows) {
      const agent = agentMap.get(p.agent_id);
      if (!agent || agent.is_deactivated) continue;
      result[p.current_stage] = (result[p.current_stage] || 0) + 1;
      const lastActivity = new Date(p.last_activity_at).getTime();
      if (
        now - lastActivity > stalledCutoff &&
        p.current_stage !== "producing" &&
        p.current_stage !== "inactive"
      ) {
        result.stalled++;
      }
    }
    return result;
  }, [progressRows, agentMap]);

  const countChecklist = (p: ProgressRow) => CHECKLIST_STEPS.filter((s) => p[s.key]).length;

  const toggleStep = async (progressId: string, key: string, currentValue: string | null) => {
    const update: Record<string, any> = { [key]: currentValue ? null : new Date().toISOString() };
    const { error } = await supabase
      .from("getting_started_progress" as any)
      .update(update)
      .eq("id", progressId);
    if (error) {
      toast.error(error.message);
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["getting-started-progress"] });
  };

  const advanceStage = async (progressId: string, newStage: Stage) => {
    const { error } = await supabase
      .from("getting_started_progress" as any)
      .update({ current_stage: newStage, stage_entered_at: new Date().toISOString() })
      .eq("id", progressId);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`Advanced to ${STAGE_META[newStage].label}`);
    queryClient.invalidateQueries({ queryKey: ["getting-started-progress"] });
  };

  // An agent's own row is read only after their agent id resolves; until then the progress query is
  // disabled (not loading), which used to flash the staff tracker board at the agent.
  if (isLoading || (!canViewAll && myAgentIdLoading)) return <PageLoadingSkeleton variant="list" />;

  // A dead feed is NOT an empty onboarding pipeline — show the failure, not a
  // false "nobody pending / all caught up", which is the one lie that would make
  // Sam (or an agent) stop chasing a stalled hire.
  if (isError) {
    return (
      <div className="space-y-6 p-4 md:p-6 page-enter">
        <PageHeader
          eyebrow="Onboarding · Getting Started"
          eyebrowIcon={<Rocket className="h-3 w-3" />}
          title="Getting Started Tracker"
          subtitle="Post-signup onboarding progress for every agent."
        />
        <QueryState status="error" label="the onboarding tracker" error={progressError} onRetry={() => void refetch()} />
      </div>
    );
  }

  // Agent with no checklist row yet (a brand-new hire, or an account not linked to an agent row):
  // never the staff tracker board. Give them the first real step instead.
  if (!canViewAll && progressRows.length === 0) {
    return (
      <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-4 page-enter">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-md bg-white dark:bg-card border border-primary/30">
            <Rocket className="h-6 w-6 text-primary" />
          </div>
          <h1 className="text-2xl font-bold">Getting Started</h1>
        </div>
        <Card>
          <CardContent className="space-y-3 p-5">
            <p className="font-semibold">Your checklist is being set up.</p>
            <p className="text-sm text-muted-foreground">
              Start with the welcome briefing: where to sign in, when to show up, and your first week.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button asChild><Link to={ONBOARDING_VIDEO.path}>Watch the welcome briefing</Link></Button>
              <Button asChild variant="outline"><Link to="/dashboard">Go to Home</Link></Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Agent self-view. Rows come newest activity first, so a duplicate row never hides the checklist.
  if (!canViewAll) {
    const p = progressRows[0];
    // The self-view never labels the agent "Inactive" (directive 2); every other stage reads as progress.
    const myStage = STAGE_META[p.current_stage as Stage];
    const stageLine = myStage && p.current_stage !== "inactive" ? myStage.label : null;
    const mySteps = CHECKLIST_STEPS.filter((s) => !("ahlExemptible" in s && s.ahlExemptible) || !ahlExempt);
    const factDone = (key: string) => Boolean(facts && FACT_FOR_STEP[key]?.(facts));
    const isDone = (key: string) => factDone(key) || Boolean(p[key]);
    // Carrier contracts are confirmed by the team (contract_review_marks). The database reverts an
    // agent's own tick on these, so the box was un-ticking itself with no explanation; it is read-only here.
    const teamConfirmed = (key: string) => TEAM_CONFIRMED_STEPS.has(key);
    const completed = mySteps.filter((s) => isDone(s.key)).length;
    const licensed = facts?.license_status === "licensed";
    return (
      <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-4 page-enter">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-md bg-white dark:bg-card border border-primary/30">
            <Rocket className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Getting Started</h1>
            <p className="text-sm text-muted-foreground">
              {stageLine
                ? <>You're in <strong className="text-foreground">{stageLine}</strong></>
                : "Here is your checklist."}
            </p>
          </div>
        </div>

        {facts && (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">What your account already shows</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              <FactLine label="Profile (name + phone)" done={Boolean(facts.profile_complete)} />
              <FactLine label={licensed ? "Licensed" : "License"} done={licensed} />
              {licensed && (
                <FactLine
                  label="Onboarding call"
                  done={Boolean(facts.onboarding_call_booked)}
                  detail={facts.onboarding_call_booked
                    ? (facts.onboarding_call_at ? `Booked ${formatDistanceToNow(new Date(facts.onboarding_call_at), { addSuffix: true })}` : "Booked")
                    : undefined}
                  action={!facts.onboarding_call_booked && facts.onboarding_booking_url
                    ? { href: facts.onboarding_booking_url, label: "Book my call" }
                    : undefined}
                />
              )}
              <FactLine
                label="Required training"
                done={Boolean(facts.required_training_complete)}
                detail={(facts.required_total ?? 0) > 0 ? `${facts.required_passed ?? 0} of ${facts.required_total} modules passed` : undefined}
              />
              {licensed && (
                <FactLine
                  label="Contracting"
                  done={Boolean(facts.contracting_done)}
                  detail={!facts.contracting_done && facts.contracting_profile_submitted ? "Profile in; carriers being confirmed" : undefined}
                />
              )}
              <FactLine label="First deal" done={Boolean(facts.first_deal_at)} />
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Your progress</CardTitle>
              <Badge variant="outline">
                {completed} / {mySteps.length}
              </Badge>
            </div>
            <Progress value={(completed / mySteps.length) * 100} className="h-2 mt-2" />
          </CardHeader>
          <CardContent className="space-y-2">
            {mySteps.map((step) => (
              <div key={step.key} className="flex items-center gap-3 p-2 rounded-lg hover:bg-muted/40">
                <Checkbox
                  checked={isDone(step.key)}
                  // A recorded fact can't be unticked; the box is only a manual override.
                  disabled={factDone(step.key) || teamConfirmed(step.key)}
                  onCheckedChange={() => toggleStep(p.id, step.key, p[step.key])}
                />
                <div className="flex-1">
                  <p className={`text-sm ${isDone(step.key) ? "text-muted-foreground line-through" : ""}`}>
                    {step.label}
                  </p>
                  {factDone(step.key) && !p[step.key] && (
                    <p className="text-[11px] text-muted-foreground">Confirmed from your account</p>
                  )}
                  {teamConfirmed(step.key) && !isDone(step.key) && (
                    <p className="text-[11px] text-muted-foreground">Your team marks this when the carrier confirms your contract</p>
                  )}
                  {"href" in step && !isDone(step.key) && (
                    <Link to={step.href} className="text-[12px] font-medium text-primary underline-offset-2 hover:underline">Do it →</Link>
                  )}
                  {"settingKey" in step && !isDone(step.key) && (
                    <div className="mt-1 flex flex-wrap gap-3">
                      {communityLinks?.slack && (
                        <a className="text-[12px] font-medium text-primary underline-offset-2 hover:underline"
                           href={communityLinks.slack} target="_blank" rel="noopener noreferrer">Open Slack invite</a>
                      )}
                      {/* MP-FIRST-STEPS: Sam (2026-11-26) wants the Discord link in the first steps too. */}
                      {communityLinks?.discord && (
                        <a className="text-[12px] font-medium text-primary underline-offset-2 hover:underline"
                           href={communityLinks.discord} target="_blank" rel="noopener noreferrer">Open Discord invite</a>
                      )}
                    </div>
                  )}
                  {p[step.key] && (
                    <p className="text-[11px] text-muted-foreground">
                      {formatDistanceToNow(new Date(p[step.key]), { addSuffix: true })}
                    </p>
                  )}
                </div>
                <Badge variant="outline" className={STAGE_META[step.stage as Stage].color + " text-[11px]"}>
                  {STAGE_META[step.stage as Stage].label}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6 page-enter">
      <PageHeader
                eyebrow="Onboarding · Getting Started"
        eyebrowIcon={<Rocket className="h-3 w-3" />}
        title="Getting Started Tracker"
        subtitle="Post-signup onboarding progress for every agent — from signed-up through field-training and into producing."
      />

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
        {(["signed_up", "onboarding", "licensing", "contracting", "field_training", "producing"] as Stage[]).map(
          (s) => (
            <button
              key={s}
              onClick={() => setStageFilter(stageFilter === s ? "all" : s)}
              className={`p-3 rounded-lg border text-left transition ${STAGE_META[s].color} ${
                stageFilter === s ? "ring-2 ring-primary" : ""
              }`}
            >
              <p className="text-[11px] uppercase opacity-70">{STAGE_META[s].label}</p>
              <p className="text-xl font-bold">{stats[s] || 0}</p>
            </button>
          ),
        )}
        <button
          onClick={() => setStageFilter(stageFilter === "stalled" ? "all" : "stalled")}
          className={`p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-left transition ${
            stageFilter === "stalled" ? "ring-2 ring-red-500" : ""
          }`}
        >
          <p className="text-[11px] uppercase opacity-70 text-red-400 flex items-center gap-1">
            <AlertCircle className="h-3 w-3" /> Stalled 5d+
          </p>
          <p className="text-xl font-bold text-red-400">{stats.stalled}</p>
        </button>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, email, phone..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={stageFilter} onValueChange={(v) => setStageFilter(v as any)}>
          <SelectTrigger aria-label="Filter onboarding by stage" className="w-[200px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All stages</SelectItem>
            <SelectItem value="stalled">Stalled (5d+)</SelectItem>
            {(Object.entries(STAGE_META) as [Stage, typeof STAGE_META.signed_up][]).map(([k, m]) => (
              <SelectItem key={k} value={k}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        {filtered.length === 0 && (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              No agents match this filter.
            </CardContent>
          </Card>
        )}
        {filtered.map((p) => {
          const agent = agentMap.get(p.agent_id);
          if (!agent) return null;
          const completed = countChecklist(p);
          const stage = STAGE_META[p.current_stage as Stage];
          const lastActivity = new Date(p.last_activity_at);
          const daysInactive = Math.floor((Date.now() - lastActivity.getTime()) / (1000 * 3600 * 24));
          const isStalled =
            daysInactive >= 5 && p.current_stage !== "producing" && p.current_stage !== "inactive";

          return (
            <Card key={p.id} className={isStalled ? "border-red-500/30" : ""}>
              <CardContent className="p-4">
                <div className="flex items-center gap-4 flex-wrap">
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2 mb-1">
                      <p className="font-semibold">{agent.display_name}</p>
                      <Badge variant="outline" className={stage.color + " text-xs"}>
                        {stage.label}
                      </Badge>
                      {isStalled && (
                        <Badge
                          variant="outline"
                          className="bg-red-500/10 text-red-400 border-red-500/30 text-xs"
                        >
                          <AlertCircle className="h-3 w-3 mr-0.5" /> Stalled {daysInactive}d
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <Progress
                        value={(completed / CHECKLIST_STEPS.length) * 100}
                        className="h-1.5 w-32"
                      />
                      <span className="text-xs text-muted-foreground">
                        {completed}/{CHECKLIST_STEPS.length} steps
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        <Clock className="h-3 w-3 inline" />{" "}
                        {formatDistanceToNow(lastActivity, { addSuffix: true })}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    {agent.phone && (
                      <Button size="sm" variant="ghost" className="h-8 w-8 p-0" asChild title="Call">
                        <a href={phoneHref(agent.phone) ?? `tel:${agent.phone}`} {...contactLinkProps(phoneHref(agent.phone))}>
                          <Phone className="h-4 w-4" />
                        </a>
                      </Button>
                    )}
                    {agent.phone && (
                      <Button size="sm" variant="ghost" className="h-8 w-8 p-0" asChild title="Text">
                        <a href={smsHref(agent.phone) ?? `sms:${agent.phone}`} {...contactLinkProps(smsHref(agent.phone))}>
                          <MessageSquare className="h-4 w-4" />
                        </a>
                      </Button>
                    )}
                    {agent.email && (
                      <Button size="sm" variant="ghost" className="h-8 w-8 p-0" asChild title="Email">
                        <a href={`mailto:${agent.email}`}>
                          <Mail className="h-4 w-4" />
                        </a>
                      </Button>
                    )}
                    <Select value={p.current_stage} onValueChange={(v) => advanceStage(p.id, v as Stage)}>
                      <SelectTrigger aria-label={`Onboarding stage for ${agent.display_name}`} className="h-8 w-[150px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.entries(STAGE_META) as [Stage, typeof STAGE_META.signed_up][]).map(
                          ([k, m]) => (
                            <SelectItem key={k} value={k}>
                              {m.label}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function FactLine({
  label,
  done,
  detail,
  action,
}: {
  label: string;
  done: boolean;
  detail?: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/60 p-2">
      {done ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
      ) : (
        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${done ? "text-foreground" : "text-muted-foreground"}`}>{label}</p>
        {detail && <p className="text-[11px] text-muted-foreground">{detail}</p>}
        {action && (
          <a
            href={action.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[12px] font-medium text-primary underline-offset-2 hover:underline"
          >
            {action.label} →
          </a>
        )}
      </div>
    </div>
  );
}
