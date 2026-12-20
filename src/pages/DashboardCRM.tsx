import { useCallback, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ClipboardCheck, Clock, Network, Download, KeyRound, Link2, Mail, MoreHorizontal, Phone, PhoneCall, RefreshCw, Send, ShieldCheck, Undo2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useTeamWorkspace } from "@/hooks/useTeamWorkspace";
import { useTeamFacts } from "@/hooks/useTeamFacts";
import { saveDashboardContact } from "@/hooks/useDashboardContacts";
import { errorMessage } from "@/lib/queryState";
import { useTeamProfiles } from "@/hooks/useTeamProfiles";
import { useTeamActivity } from "@/hooks/useTeamActivity";
import { rosterActivity, rosterForList, rosterForMap, type ActivityFilter } from "@/lib/teamActivity";
import { usePortalLoginSender } from "@/hooks/usePortalLoginSender";
import { useRealtimeTable } from "@/shared/realtime/useRealtimeTable";
import { type RosterRow } from "@/lib/teamRoster";
import { ROSTER_PARTS, partRows } from "@/lib/productionMetrics";
import { foldMergedTwins, teamStage, type TeamMember } from "@/lib/teamList";
import { TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageLoadingSkeleton } from "@/components/ui/page-loading-skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ApplicationDetailSheet } from "@/components/dashboard/ApplicationDetailSheet";
import { DeactivateAgentDialog } from "@/components/dashboard/DeactivateAgentDialog";
import { AgentQuickEditDialog } from "@/components/dashboard/AgentQuickEditDialog";
import { TeamEngagementPanel } from "@/components/dashboard/TeamEngagementPanel";
import { ContractingReviewWorkspace } from "@/components/contracting-review/ContractingReviewWorkspace";
import { TeamAttendance } from "@/components/team/TeamAttendance";
import { BringBackList } from "@/components/team/BringBackList";
import { ContractingCallList } from "@/components/team/ContractingCallList";
import { LicensedHireClockTab } from "@/components/team/LicensedHireClockTab";
import { TeamMap } from "@/components/team/TeamMap";
import { TeamList } from "@/components/team/TeamList";
import { TeamCheckInDeadlines, TeamCheckInPanel, useTeamCheckins } from "@/components/team/TeamCheckInPanel";
import { TeamPersonDrawer, type TeamPersonManage } from "@/components/team/TeamPersonDrawer";

/**
 * My Team (OVERHAUL-myteam, 2026-10-31). Sam: "I literally just look at it and it gave me a full headache."
 *
 * One list (src/components/team/TeamList.tsx): four numbers that each open their list, then everyone on the
 * team in the order to work them, each row showing their step in colour and words and one button. Tapping a
 * person opens their card (?person=), which manages their training stage, work days, login and roster status.
 *
 * The support jobs keep their own views, one tap away under the tabs and in the URL (?view=): Attendance,
 * Contracting (the carrier review), Contracting calls, and for the owner Logins (who signed in, what was
 * sent, course progress). ?view=overview, the old name of the list, still lands on it.
 *
 * Every number and row reads the roster functions, which are authorised server-side (admin, manager, VA
 * manager and VA see the agency or their downline; an agent sees their own team), so a VA with no agent
 * record of their own still reads the agency roster.
 */
interface RosterContact {
  agent_id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
}

type Mode = "team" | "map" | "deadlines" | "bring_back" | "attendance" | "work" | "link" | "clock" | "logins";
const VIEWS: Array<{ key: Mode; label: string; param: string; icon: typeof Users; adminOnly?: boolean; adminOrManager?: boolean }> = [
  { key: "team", label: "Team", param: "team", icon: Users },
  { key: "map", label: "Team map", param: "map", icon: Network },
  { key: "deadlines", label: "Deadlines", param: "deadlines", icon: Clock, adminOrManager: true },
  // MP-TEAM-BRING-BACK (2026-11-27). Sam: "the ones that I can bring back with contracts and all." Everyone off the roster
  // who holds a contract, wrote business or holds Sam's Ethos contract with no account here (src/components/team/BringBackList.tsx).
  { key: "bring_back", label: "Bring back", param: "bring-back", icon: Undo2 },
  { key: "attendance", label: "Attendance", param: "attendance", icon: ClipboardCheck },
  { key: "work", label: "Contracting", param: "contracting", icon: ShieldCheck },
  { key: "link", label: "Contracting calls", param: "link", icon: Phone },
  // WP5: v_licensed_hire_clock is gated server-side to admin + the manager role (Aisha); the tab shows only to them.
  { key: "clock", label: "Licensed hire clock", param: "hire-clock", icon: Clock, adminOrManager: true },
  { key: "logins", label: "Logins", param: "logins", icon: KeyRound, adminOnly: true },
];
/** ?view=overview is the list's old name; a link that still carries it lands on the list. */
const modeFromParam = (v: string | null): Mode | null => (v === "overview" ? "team" : VIEWS.find((m) => m.param === v)?.key ?? null);

/** Merged duplicates for these agent ids, read in groups of 100 ids so the request stays short. */
async function readCanonicalMap(agentIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (let i = 0; i < agentIds.length; i += 100) {
    const result = await supabase.from("v_agent_canonical_map").select("agent_id, canonical_agent_id").in("agent_id", agentIds.slice(i, i + 100));
    for (const row of partRows<{ agent_id: string | null; canonical_agent_id: string | null }>(ROSTER_PARTS.canonical, result)) {
      if (row.agent_id && row.canonical_agent_id) map.set(row.agent_id, row.canonical_agent_id);
    }
  }
  return map;
}

export default function DashboardCRM() {
  usePageTitle("My Team");
  const { user, isAdmin, isManager, isTeamLeader, isVa, isVaManager, isLoading: authLoading } = useAuth();
  const { agentId: myAgentId } = useAgentIdentity();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const todayKey = useBusinessToday();
  const portalLogins = usePortalLoginSender();
  const [viewAppTarget, setViewAppTarget] = useState<{ agentId: string } | null>(null);
  const [deactivateAgent, setDeactivateAgent] = useState<{ id: string; name: string; managerId?: string } | null>(null);
  const [editLoginAgent, setEditLoginAgent] = useState<{ id: string; name: string } | null>(null);
  const [markingTalkedId, setMarkingTalkedId] = useState<string | null>(null);
  const [emailingFirstStepsId, setEmailingFirstStepsId] = useState<string | null>(null);
  const canManage = isAdmin || isManager;
  // builders-1: anyone with a team gets the check-in tools (team_checkin_workspace / save_team_checkin
  // admit fn_is_team_leader and scope to the caller's downline). Edits that still need the manager
  // role (login, hide, talked, email) stay on canManage.
  const canLead = canManage || isTeamLeader === true;

  // The canonical roster: who is on this team, with their production, contacts and free-lead status.
  const rosterQuery = useQuery({
    queryKey: ["crm-agent-roster"],
    enabled: !authLoading && !!user,
    staleTime: 60_000,
    queryFn: async (): Promise<RosterRow[]> => {
      const [{ rosterRows, canonicalMap }, pulseResult, contactResult, freeLeadsResult] = await Promise.all([
        supabase.rpc("crm_agent_roster" as never).then(async (result) => {
          const rosterRows = partRows<RosterRow>(ROSTER_PARTS.roster, result);
          // Only the roster IDs are needed to find merged people. Start while the other reads run.
          const canonicalMap = await readCanonicalMap(rosterRows.map((row) => row.agent_id));
          return { rosterRows, canonicalMap };
        }),
        supabase.rpc("crm_agent_sales_pulse" as never),
        supabase.rpc("crm_agent_contacts" as never),
        supabase.rpc("crm_agent_free_leads_status" as never),
      ]);
      // partRows tags a failure with the read that produced it, so the error names the part that did not load. A
      // part that stops exactly at the platform page limit may be cut short, so it fails too rather than showing a
      // roster that quietly ends.
      const pulseRows = partRows<Pick<RosterRow, "agent_id" | "today_alp" | "today_deals" | "selling_streak_days">>(ROSTER_PARTS.salesPulse, pulseResult);
      const contactRows = partRows<RosterContact>(ROSTER_PARTS.contacts, contactResult);
      const freeLeadsRows = partRows<{ agent_id: string; qualifies: boolean; reason: string; needed_for_qual: number | string }>(ROSTER_PARTS.freeLeads, freeLeadsResult);
      const pulseByAgent = new Map(pulseRows.map((row) => [row.agent_id, row] as const));
      const contactByAgent = new Map(contactRows.map((row) => [row.agent_id, row] as const));
      const freeLeadsByAgent = new Map(freeLeadsRows.map((row) => [row.agent_id, row] as const));
      const merged = rosterRows.map((row) => ({
        ...row,
        full_name: contactByAgent.get(row.agent_id)?.full_name ?? row.full_name,
        email: contactByAgent.get(row.agent_id)?.email ?? row.email,
        phone: contactByAgent.get(row.agent_id)?.phone ?? row.phone,
        today_alp: pulseByAgent.get(row.agent_id)?.today_alp ?? 0,
        today_deals: pulseByAgent.get(row.agent_id)?.today_deals ?? 0,
        selling_streak_days: pulseByAgent.get(row.agent_id)?.selling_streak_days ?? 0,
        free_leads_qualified: freeLeadsByAgent.get(row.agent_id)?.qualifies ?? false,
        free_leads_reason: freeLeadsByAgent.get(row.agent_id)?.reason ?? null,
        free_leads_needed_for_qual: freeLeadsByAgent.get(row.agent_id)?.needed_for_qual ?? null,
      }));
      // crm_agent_roster() lists a merged duplicate as its own person, with whatever was posted under its id. Fold
      // each into its canonical person so nobody is listed twice or shows "no sale" while the duplicate holds it.
      return foldMergedTwins(merged, canonicalMap);
    },
  });

  // MP-361: every handler below invalidates and ignores the payload, so a burst of row events needs ONE refetch.
  const CRM_COALESCE_MS = 750;
  const refreshRoster = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["crm-agent-roster"] });
    void queryClient.invalidateQueries({ queryKey: ["crm-agent-profile-facts"] });
  }, [queryClient]);
  useRealtimeTable({ table: "agents", channelSuffix: "crm", coalesceMs: CRM_COALESCE_MS }, refreshRoster);
  useRealtimeTable({ table: "deals", channelSuffix: "crm-production", coalesceMs: CRM_COALESCE_MS }, refreshRoster);
  useRealtimeTable({ table: "agentlink_book", channelSuffix: "crm-production", coalesceMs: CRM_COALESCE_MS }, refreshRoster);
  useRealtimeTable({ table: "production_external_daily_snapshots", channelSuffix: "crm-production", coalesceMs: CRM_COALESCE_MS }, refreshRoster);
  useRealtimeTable({ table: "production_external_deals", channelSuffix: "crm-production", coalesceMs: CRM_COALESCE_MS }, refreshRoster);

  const { data: checkinWorkspace } = useTeamCheckins(null, canLead);
  const rows = useMemo(() => rosterQuery.data ?? [], [rosterQuery.data]);
  const checkinByAgent = useMemo(() => new Map(
    checkinWorkspace?.recent_checkins.map((item) => [item.agent_id, item]),
  ), [checkinWorkspace]);
  const team = useTeamWorkspace(rows, !rosterQuery.isLoading);
  // `=== true`: useTeamFacts defaults `enabled` to true, so an undefined here must not slip through.
  const facts = useTeamFacts(team.contractingEnabled || isTeamLeader === true);
  const factsById = useMemo(() => new Map((facts.facts?.people ?? []).map((p) => [p.agent_id, p] as const)), [facts.facts]);
  // MP-TEAM-PROFILE-FACTS (2026-11-27): state, Instagram, Ethos and carrier contracts, sign-in, production by carrier.
  // Authorised like the roster, so everyone who reads the list reads these; read apart so a failure here cannot hide the list.
  const profiles = useTeamProfiles(!authLoading && !!user);
  const members = useMemo<TeamMember[]>(
    () => rows.map((row) => ({
      row, facts: factsById.get(row.agent_id) ?? null, profile: profiles.data?.[row.agent_id] ?? null,
      lastCheckin: checkinByAgent.get(row.agent_id)?.last_checkin ?? undefined,
    })),
    [rows, factsById, profiles.data, checkinByAgent, checkinWorkspace],
  );
  // Owner, 2026-12-09: the hierarchy showed 100+ people, most of them gone. The list and the map now open on the
  // people who sold or signed in over the last 60 days; the rest are one tap away and nobody is changed. If the
  // activity read fails, everyone is shown as before and the choice is simply not offered.
  const activityQuery = useTeamActivity(!authLoading && !!user);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("active");
  const activity = useMemo(
    () => (activityQuery.data ? rosterActivity(rows, activityQuery.data, Date.now()) : null),
    [rows, activityQuery.data],
  );
  const shownFilter: ActivityFilter = activity ? activityFilter : "all";
  const shownMembers = useMemo(
    () => (activity ? rosterForList(members, activity.stateById, shownFilter) : members),
    [members, activity, shownFilter],
  );
  const mapRows = useMemo(
    () => (activity ? rosterForMap(rows, activity.stateById, shownFilter) : rows),
    [rows, activity, shownFilter],
  );
  const factsState = !facts.canRead ? "none" : facts.facts ? "ready" : facts.query.isError ? "error" : "loading";
  const profileState = profiles.data ? "ready" : profiles.isError ? "error" : "loading";

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["crm-agent-roster"] });
    void queryClient.invalidateQueries({ queryKey: ["team-facts"] });
    void queryClient.invalidateQueries({ queryKey: ["crm-agent-profile-facts"] });
  }, [queryClient]);

  // The roster and its map share permissions. Other views require workspace access.
  const requested = modeFromParam(searchParams.get("view")) ?? "team";
  // A team leader without the manager role sees the views whose reads and writes admit them.
  const leaderView = (key: Mode) => key === "deadlines";
  const views = VIEWS.filter((v) => (team.contractingEnabled || v.key === "team" || v.key === "map" || (isTeamLeader && leaderView(v.key)))
    && (!v.adminOnly || isAdmin)
    && (!v.adminOrManager || isAdmin || isManager || (isTeamLeader && leaderView(v.key))));
  const showViewSwitcher = team.contractingEnabled || isTeamLeader === true;
  const mode: Mode = views.some((v) => v.key === requested) ? requested : "team";
  const showView = (m: Mode) => {
    const next = new URLSearchParams(searchParams);
    if (m === "team") next.delete("view");
    else next.set("view", VIEWS.find((v) => v.key === m)!.param);
    setSearchParams(next, { replace: true });
  };

  // 2026-09-30 (Sam): "a button to download all agents: first name, last name, email, NPN."
  const downloadAgentsCsv = async () => {
    const { data, error } = await supabase.rpc("crm_agents_export" as never);
    if (error) { toast.error(`Export failed: ${error.message}`); return; }
    const exported = (data ?? []) as Array<Record<string, string | null>>;
    if (exported.length === 0) { toast.error("The agent download is for the owner's login."); return; }
    const cols = ["first_name", "last_name", "email", "npn", "phone", "status", "license_status", "manager_name", "agent_code", "start_date"];
    const cell = (v: string | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [cols.join(","), ...exported.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n");
    const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `apex-agents-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    toast.success(`Downloaded ${exported.length} agents.`);
  };
  const copyCheckInLink = async () => {
    try {
      await navigator.clipboard.writeText("https://galaxyfinancial.org/agent-login");
      toast.success("Check-in link copied. Paste it into a text or DM.");
    } catch {
      toast.error("Could not copy. The link is galaxyfinancial.org/agent-login.");
    }
  };

  // The person card's management actions. Each one is a receipt: it says what landed, never assumes.
  const selected = team.row;
  const selectedName = selected?.full_name ?? "This agent";
  const personFacts = team.selectedId ? factsById.get(team.selectedId) ?? null : null;
  // One write for the card's "Mark checked in" and the row's "Talked": the stamp the drop-off ranking reads.
  const checkIn = async (row: Pick<RosterRow, "agent_id" | "full_name">) => {
    // Keep linked applications current. Direct hires can record contact on their agent ID.
    const { data: agent, error: readError } = await supabase.from("agents").select("source_application_id").eq("id", row.agent_id).maybeSingle();
    if (readError) { toast.error(`Check-in did not save: ${readError.message}`); return; }
    if (!agent?.source_application_id) {
      try {
        await saveDashboardContact(row.agent_id, "talked");
        void queryClient.invalidateQueries({ queryKey: ["team-checkins", user?.id] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard-contacts", user?.id] });
        toast.success(`${row.full_name ?? "Agent"} marked checked in`);
      } catch (error) { toast.error(errorMessage(error)); }
      return;
    }
    const checkedInAt = new Date().toISOString();
    const { data: confirmed, error } = await supabase.from("applications").update({ last_contacted_at: checkedInAt }).eq("id", agent.source_application_id).select("id").maybeSingle();
    if (error) { toast.error(`Check-in did not save: ${error.message}`); return; }
    if (confirmed?.id !== agent.source_application_id) { toast.error("The contact update could not be confirmed."); return; }
    void queryClient.invalidateQueries({ queryKey: ["dashboard-contacts", user?.id] });
    toast.success(`${row.full_name ?? "Agent"} marked checked in`);
    // The roster carries last_contacted_at, so this refetch is what re-sorts the row.
    refreshAll();
  };
  const markTalked = async (agentId: string) => {
    const row = rows.find((r) => r.agent_id === agentId);
    if (!row || markingTalkedId) return;
    setMarkingTalkedId(agentId);
    try { await checkIn(row); } finally { setMarkingTalkedId(null); }
  };
  /**
   * Send links > Email the first steps: re-queue the hired first-steps email and run the sender, the way
   * /admin/email-gaps does. meta.resend_nonce is required: the sender folds it into Resend's idempotency key,
   * and without it Resend refuses the re-send under the previous key (fixed in the sender, 154be324). The toast
   * reports this person's own queue row, never the round-trip: the sender drains the whole queue, so even a
   * response that sent someone's email is not proof it sent this one.
   */
  const emailFirstSteps = async (agentId: string) => {
    const row = rows.find((r) => r.agent_id === agentId);
    if (!row || emailingFirstStepsId) return;
    const who = row.full_name ?? "This agent";
    if (row.license_status !== "licensed") { toast.error(`${who} is not licensed yet. The first-steps email goes to licensed hires only.`); return; }
    if (!row.email) { toast.error(`${who} has no email on file.`); return; }
    setEmailingFirstStepsId(agentId);
    try {
      const { error: queueError } = await supabase.from("agent_onboarding_queue").upsert(
        { agent_id: agentId, email_kind: "course", target_send_at: new Date().toISOString(), sent_at: null, attempt_count: 0, last_error: null, meta: { resend_nonce: String(Date.now()) } },
        { onConflict: "agent_id,email_kind" },
      );
      if (queueError) { toast.error(`Could not queue the email: ${queueError.message}`); return; }
      const { data, error } = await supabase.functions.invoke("send-agent-onboarding-email", { body: {} });
      if (error) { toast.error(`The sender failed: ${error.message}`); return; }
      const result = (data ?? {}) as { sent?: number; errors?: Array<{ agent_id?: string; error?: string }> };
      const theirError = result.errors?.find((e) => e.agent_id === agentId)?.error;
      const { data: after, error: readError } = await supabase.from("agent_onboarding_queue").select("sent_at, last_error")
        .eq("agent_id", agentId).eq("email_kind", "course").order("target_send_at", { ascending: false }).limit(1);
      const queued = after?.[0] ?? null;
      if (!readError && queued?.sent_at) { toast.success(`First steps emailed to ${row.email}`); return; }
      if (readError) {
        // The sender answered but the row could not be read back: say exactly that, never "sent".
        if (Number(result.sent ?? 0) >= 1) toast.message(`The sender ran (${result.sent} sent) but ${who}'s row could not be read back: ${readError.message}`);
        else toast.error(theirError ?? `Not sent. ${who}'s row could not be read back: ${readError.message}`);
        return;
      }
      toast.error(theirError ?? queued?.last_error ?? `The sender ran and did not send ${who}'s email. Nothing on the row says why.`);
    } finally {
      setEmailingFirstStepsId(null);
    }
  };
  const sendPortalLogin = async (row: RosterRow) => {
    try {
      const { data, error } = await supabase.functions.invoke("send-agent-portal-login", { body: { agentId: row.agent_id } });
      if (error) throw error;
      if ((data as { success?: boolean; error?: string } | null)?.success === false) throw new Error((data as { error?: string }).error || "Failed");
      toast.success(`Portal login sent to ${row.email ?? row.full_name ?? "the agent"}`);
    } catch (err) { toast.error(err instanceof Error ? err.message : "Failed to send"); }
  };
  const hideFromRoster = async (row: RosterRow) => {
    const { error } = await supabase.from("agents").update({ is_inactive: true }).eq("id", row.agent_id);
    if (error) { toast.error(`Could not hide: ${error.message}`); return; }
    toast.success(`${row.full_name ?? "Agent"} hidden from the roster`);
    team.closePerson();
    refreshAll();
  };
  const manage: TeamPersonManage | undefined = selected && team.contractingEnabled ? {
    facts: personFacts,
    factsLoading: facts.query.isLoading,
    canEdit: facts.canEdit,
    saving: (what) => facts.isPending(selected.agent_id, what),
    setStage: (s) => { void facts.setStage(selected.agent_id, selectedName, s); },
    setWorkdays: (days, from) => facts.setWorkdays(selected.agent_id, selectedName, days, from),
    ...(canManage ? {
      onCheckIn: () => { void checkIn(selected); },
      onEmailFirstSteps: () => { void emailFirstSteps(selected.agent_id); },
      emailingFirstSteps: emailingFirstStepsId === selected.agent_id,
      ...(isAdmin ? { onSendPortalLogin: () => { void sendPortalLogin(selected); } } : {}),
      onEditLogin: () => setEditLoginAgent({ id: selected.agent_id, name: selectedName }),
      onViewApplication: () => setViewAppTarget({ agentId: selected.agent_id }),
      onHide: () => { void hideFromRoster(selected); },
      onDeactivate: () => setDeactivateAgent({ id: selected.agent_id, name: selectedName, managerId: selected.manager_id ?? undefined }),
    } : {}),
  } : undefined;

  if (authLoading) return <PageLoadingSkeleton variant="table" />;

  const seesOthers = isAdmin || isManager || isVa || isVaManager;
  // One line on a 390px phone, where the header clamps the subtitle to one line.
  const subtitle = "Call, coach and follow through from hire to first sale.";
  const currentView = views.find((v) => v.key === mode) ?? views[0];
  const CurrentViewIcon = currentView.icon;
  // The page's less frequent actions. Icon-only on a phone so it shares the list's control row; named from 640px.
  const moreMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-11 w-11 gap-1.5 bg-card px-0 sm:w-auto sm:px-4" aria-label="More actions">
          <MoreHorizontal className="h-4 w-4 shrink-0" aria-hidden /> <span className="hidden sm:inline">More</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {isAdmin ? (
          <DropdownMenuItem className="min-h-11" disabled={portalLogins.sending} onClick={() => portalLogins.send()}>
            <Mail className="mr-2 h-4 w-4" aria-hidden /> {portalLogins.sending ? "Sending..." : "Send portal logins (all)"}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-11" onClick={() => { void copyCheckInLink(); }}>
          <Link2 className="mr-2 h-4 w-4" aria-hidden /> Copy check-in link
        </DropdownMenuItem>
        {/* crm_agents_export returns rows to the owner only, so only the owner gets the item (builders-8). */}
        {isAdmin ? (
          <DropdownMenuItem className="min-h-11" onClick={() => { void downloadAgentsCsv(); }}>
            <Download className="mr-2 h-4 w-4" aria-hidden /> Download agents CSV
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-11" onClick={refreshAll}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden /> Reload
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  // A list with no rows yet is how a new manager or agent first sees this page: give them the way to grow it.
  const emptyAction = canManage ? (
    <Button asChild variant="outline" className="h-11"><Link to="/admin/invite-links"><UserPlus className="h-4 w-4" aria-hidden /> Invite an agent</Link></Button>
  ) : !seesOthers ? (
    <Button asChild variant="outline" className="h-11"><Link to="/dashboard/referrals/new"><Send className="h-4 w-4" aria-hidden /> Refer a recruit</Link></Button>
  ) : undefined;

  // A team lead works their agents who are not selling yet on Call now. Anyone with a direct report is a
  // team lead to the database, whatever menu their account mode gives them, so the way in lives here.
  const leadsAgents = !isAdmin && Boolean(myAgentId) && rows.some((row) => row.manager_id === myAgentId && row.agent_id !== myAgentId);

  const rosterStatus = rosterQuery.data !== undefined ? "ready" : rosterQuery.isError ? "error" : "loading";
  const staleSince = rosterQuery.data !== undefined && rosterQuery.isError ? rosterQuery.dataUpdatedAt : null;

  return (
    <>
      <div className="team-screen mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pb-24 pt-4 sm:px-6">
        <PageHeader
          className="mb-0 rounded-2xl border border-border bg-card p-4 sm:p-6"
          icon={<Users />}
          tone="cool"
          title="My Team"
          subtitle={subtitle}
        />

        {leadsAgents ? (
          <Button asChild variant="outline" className="h-12 w-full justify-between bg-card px-4 text-[15px]">
            <Link to="/dashboard/recruiting/call-now?lane=team">
              <span className="inline-flex items-center gap-2">
                <PhoneCall className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                Call my team
              </span>
              <span className="truncate text-sm font-normal text-muted-foreground">Agents not selling yet</span>
            </Link>
          </Button>
        ) : null}

        {showViewSwitcher ? (
          // On a phone the views are one menu, so the list starts on the first screen; from 640px they are tabs.
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="h-11 w-full justify-between bg-card px-4 text-[15px] sm:hidden" aria-label={`Team view: ${currentView.label}`}>
                <span className="inline-flex items-center gap-2">
                  <span className="font-normal text-muted-foreground">View:</span>
                  <CurrentViewIcon className={cn("h-4 w-4", TONE_CLASS.cool.text)} aria-hidden />
                  {currentView.label}
                </span>
                <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
              {views.map((v) => {
                const Icon = v.icon;
                return (
                  <DropdownMenuItem key={v.key} className={cn("min-h-11 gap-2 text-[15px]", mode === v.key && "font-semibold")} onSelect={() => showView(v.key)}>
                    <Icon className={cn("h-4 w-4", mode === v.key ? TONE_CLASS.cool.text : "text-muted-foreground")} aria-hidden /> {v.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {showViewSwitcher ? (
          <div role="group" aria-label="Team view" className="hidden flex-wrap gap-1 rounded-xl border border-border bg-muted/30 p-1 sm:flex">
            {views.map((v) => {
              const Icon = v.icon;
              const isActive = mode === v.key;
              return (
                <button key={v.key} type="button" onClick={() => showView(v.key)} aria-pressed={isActive}
                  className={cn(
                    "inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium leading-5 transition-colors",
                    "focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]",
                    isActive ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
                  )}>
                  <Icon className={cn("h-[18px] w-[18px] shrink-0", isActive && TONE_CLASS.cool.text)} aria-hidden />
                  {v.label}
                </button>
              );
            })}
          </div>
        ) : null}

        {mode === "map" && !team.contractingEnabled && <Button variant="outline" className="self-start" onClick={() => showView("team")}>Back to team roster</Button>}
        {(mode === "map" || mode === "team") && activity && rosterStatus === "ready" && (
          <div role="group" aria-label="Who to show" className="flex flex-wrap items-center gap-2">
            {([
              ["active", `Active (${activity.counts.active})`],
              ["new", `New, not started (${activity.counts.new})`],
              ["quiet", `Quiet (${activity.counts.quiet})`],
              ["all", `Everyone (${rows.length})`],
            ] as const).map(([key, label]) => (
              <Button key={key} type="button" size="sm" variant={shownFilter === key ? "default" : "outline"}
                className="min-h-11" aria-pressed={shownFilter === key} onClick={() => setActivityFilter(key)}>
                {label}
              </Button>
            ))}
            <p className="basis-full text-sm text-foreground/80">Active means a sale in the last 60 days or on the site in the last 14. Nobody is removed: the others are one tap away.</p>
          </div>
        )}
        {mode === "map" && (rosterStatus === "ready" ? <TeamMap rows={mapRows} onOpen={team.openPerson} stateById={activity?.stateById} homeId={myAgentId} />
          : rosterStatus === "error" ? <p role="alert">The team map could not load. <Button variant="outline" onClick={() => void rosterQuery.refetch()}>Retry</Button></p>
          : <p role="status">Loading team hierarchy…</p>)}
        {mode === "team" ? (
          <TeamList
            members={shownMembers}
            status={rosterStatus}
            error={rosterQuery.error}
            staleSince={staleSince}
            fetching={rosterQuery.isFetching}
            onRetry={() => { void rosterQuery.refetch(); }}
            factsState={factsState}
            onRetryFacts={() => { void facts.query.refetch(); }}
            todayKey={todayKey}
            myAgentId={myAgentId}
            showUpline={seesOthers}
            selectedId={team.selectedId}
            meetingEnabled={canLead}
            onOpenPerson={team.openPerson}
            emptyAction={emptyAction}
            pageActions={moreMenu}
            onMarkTalked={canManage ? (id) => { void markTalked(id); } : undefined}
            markingTalkedId={markingTalkedId}
            onEmailFirstSteps={canManage ? (id) => { void emailFirstSteps(id); } : undefined}
            emailingFirstStepsId={emailingFirstStepsId}
            profileState={profileState}
            onRetryProfiles={() => { void profiles.refetch(); }}
          />
        ) : mode === "deadlines" && canLead ? (
          <TeamCheckInDeadlines />
        ) : mode === "bring_back" ? (
          <BringBackList onRestored={refreshAll} rosterCount={rows.length} />
        ) : mode === "attendance" ? (
          <TeamAttendance />
        ) : mode === "work" ? (
          <ContractingReviewWorkspace />
        ) : mode === "link" ? (
          <ContractingCallList />
        ) : mode === "clock" ? (
          <LicensedHireClockTab onOpenPerson={team.openPerson} />
        ) : mode === "logins" ? (
          <TeamEngagementPanel defaultOpen />
        ) : null}
      </div>

      <TeamPersonDrawer
        open={Boolean(team.selectedId) && Boolean(team.row)}
        onOpenChange={(o) => { if (!o) team.closePerson(); }}
        row={team.row}
        stage={team.row ? teamStage({ row: team.row, facts: personFacts }, todayKey) : undefined}
        profile={team.selectedId && profiles.data ? profiles.data[team.selectedId] ?? null : null}
        profileState={profileState}
        manage={manage}
        checkin={canLead && team.row && !team.row.is_sync_only
          ? <TeamCheckInPanel key={team.row.agent_id} member={{
            row: team.row, facts: personFacts ?? null, profile: profiles.data?.[team.row.agent_id] ?? null,
          }} members={members} today={todayKey} openPerson={team.openPerson} />
          : undefined}
        onOpenContracting={(id) => {
          // Drive the URL: ?view=contracting is what this page reads, ?review= is what the review follows (and what a
          // shared link carries); dropping ?person= closes the drawer.
          const next = new URLSearchParams(searchParams);
          next.set("view", "contracting"); next.set("review", id); next.delete("person");
          setSearchParams(next, { replace: true });
        }}
      />

      <ApplicationDetailSheet open={!!viewAppTarget} onOpenChange={(o) => !o && setViewAppTarget(null)} agentId={viewAppTarget?.agentId} onRefresh={refreshAll} />
      <DeactivateAgentDialog open={!!deactivateAgent} onOpenChange={(o) => !o && setDeactivateAgent(null)} agentId={deactivateAgent?.id || ""} agentName={deactivateAgent?.name || ""} currentManagerId={deactivateAgent?.managerId} onComplete={() => { setDeactivateAgent(null); team.closePerson(); refreshAll(); }} />
      {editLoginAgent ? (
        <AgentQuickEditDialog open onOpenChange={(o) => !o && setEditLoginAgent(null)} agentId={editLoginAgent.id} currentName={editLoginAgent.name} onUpdate={refreshAll} />
      ) : null}
    </>
  );
}
