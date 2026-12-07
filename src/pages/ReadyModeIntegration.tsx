// ReadyModeIntegration — operator surface for the dialer sync.
//
// Until Sam drops API credentials into system_settings, this page shows
// "awaiting credentials" + the connection form. Once enabled, it surfaces:
//   - Today's call feed (v_readymode_today)
//   - Per-agent dial activity (v_readymode_agent_today)
//   - Last sync timestamp + recent errors (readymode_sync_log)
//   - Manual "Sync now" button
//
// Recording playback uses the authorized private copy selected by the internal call ID.

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Phone, RefreshCw, Settings, CheckCircle2, XCircle,
  AlertCircle, Activity, Clock, Loader2,
  ShieldAlert, Copy, Users, Webhook, ExternalLink, Headphones, Search,
} from "lucide-react";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PageHeader } from "@/components/ui/page-header";
import { GlassCard } from "@/components/ui/glass-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DialerWarmup } from "@/components/competition/DialerWarmup";
import { RaceMeter } from "@/components/competition/RaceMeter";
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { formatPhoneDisplay } from "@/lib/phone";
import { toast } from "sonner";

interface Setting { key: string; value: string; updated_at: string; }
interface CallRow {
  id: string;
  agent_id: string | null;
  agent_name: string | null;
  campaign_name: string | null;
  lead_phone: string | null;
  lead_first_name: string | null;
  lead_last_name: string | null;
  disposition: string | null;
  duration_seconds: number | null;
  call_started_at: string | null;
  matched_application_id: string | null;
}
interface AgentRow {
  agent_id: string | null;
  agent_name: string;
  calls_today: number;
  connects: number;
  voicemails: number;
  no_answers: number;
  hours_called: number | string;
  last_call_at: string | null;
}
interface SyncLog {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  pulled_count: number | null;
  inserted_count: number | null;
  matched_count: number | null;
  error_message: string | null;
}
interface DormantSeat {
  agent_id: string;
  agent_name: string;
  email: string | null;
  has_dialer_login: boolean;
  status: string | null;
  is_inactive: boolean;
  is_deactivated: boolean;
  calls_last_7d: number;
  calls_last_30d: number;
  last_call_at: string | null;
}
interface IngestHealth {
  current_mode: string;
  webhook_enabled: boolean;
  pull_enabled: boolean;
  last_ingest_at: string | null;
  seconds_since_last_ingest: number | null;
  ingest_24h: number;
  ingest_total: number;
  last_heartbeat_at: string | null;
  seconds_since_heartbeat: number | null;
  last_error: string | null;
  last_error_at: string | null;
  status: string;
}
interface StrikeStanding {
  agent_id: string;
  agent_name: string;
  active_count: number;
  active_warnings: number;
  active_minor: number;
  active_major: number;
  active_terminal: number;
  standing: string;
}

const RECENT_CALL_LIMIT = 200;

type FeedState = "loading" | "error" | "unavailable" | "ready";
type FeedQuery = { isPending: boolean; isError: boolean; data: unknown; refetch: () => unknown };

function feedState(query: FeedQuery): FeedState {
  if (query.isPending) return "loading";
  if (query.isError) return "error";
  return query.data == null ? "unavailable" : "ready";
}

const FEED_LABEL: Record<Exclude<FeedState, "ready">, string> = {
  loading: "Loading",
  error: "Read failed",
  unavailable: "Unavailable",
};

type ConnectionSetting = {
  key: string;
  label: string;
  secret?: boolean;
  options?: { value: string; label: string }[];
  defaultValue?: string;
};
const CONNECTION_SETTINGS: ConnectionSetting[] = [
  { key: "readymode_api_base_url", label: "ReadyMode account URL" },
  { key: "readymode_api_key", label: "API key", secret: true },
  { key: "readymode_account_id", label: "Account ID" },
  { key: "readymode_auth_mode", label: "Sign-in method", defaultValue: "browser_login",
    options: [{ value: "browser_login", label: "Manager login" }, { value: "api", label: "API key" }] },
  { key: "readymode_sync_enabled", label: "Call sync", defaultValue: "false",
    options: [{ value: "true", label: "On" }, { value: "false", label: "Off" }] },
  { key: "readymode_webhook_secret", label: "Webhook secret", secret: true },
];
const SETTING_KEYS = CONNECTION_SETTINGS.map((setting) => setting.key);

export default function ReadyModeIntegration() {
  usePageTitle("ReadyMode · Galaxy");
  const qc = useQueryClient();
  const [tab, setTab] = useState("calls");
  const [pendingAction, setPendingAction] = useState<"save" | "sync" | null>(null);
  const busy = pendingAction !== null;
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const settingsDirty = Object.keys(editValues).length > 0;
  useEffect(() => blockDeploymentRefreshWhile(() => settingsDirty || busy), [settingsDirty, busy]);

  const settings = useQuery({
    queryKey: ["readymode-settings"],
    enabled: tab === "settings",
    queryFn: async () => {
      const { data, error } = await supabase
        .from("system_settings")
        .select("key, value, updated_at")
        .in("key", SETTING_KEYS);
      if (error) throw error;
      if (!data) throw new Error("ReadyMode settings response is missing");
      return data as Setting[];
    },
  });

  const calls = useQuery({
    queryKey: ["readymode-today"],
    enabled: tab === "calls",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_readymode_today").select("id, agent_id, agent_name, campaign_name, lead_phone, lead_first_name, lead_last_name, disposition, duration_seconds, call_started_at, matched_application_id")
        .order("call_started_at", { ascending: false })
        .limit(RECENT_CALL_LIMIT);
      if (error) throw error;
      if (!data) throw new Error("ReadyMode callrow response is missing");
      return data as unknown as CallRow[];
    },
  });

  const dailyTotal = useQuery({
    queryKey: ["readymode-today-total"],
    enabled: tab === "calls",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("v_readymode_today")
        .select("id", { count: "exact", head: true });
      if (error || typeof count !== "number") throw error ?? new Error("ReadyMode daily total is missing");
      return count;
    },
  });

  const agents = useQuery({
    queryKey: ["readymode-agents-today"],
    enabled: tab === "agents",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_readymode_agent_today").select("agent_id, agent_name, calls_today, connects, voicemails, no_answers, hours_called")
        .order("calls_today", { ascending: false });
      if (error) throw error;
      if (!data) throw new Error("ReadyMode agentrow response is missing");
      return data as unknown as AgentRow[];
    },
  });

  const unmappedAgentCalls = useQuery({
    queryKey: ["readymode-unmapped-agent-calls-24h"],
    enabled: tab === "agents",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, count, error } = await supabase
        .from("readymode_dialer_calls")
        .select("agent_raw", { count: "exact" })
        .is("agent_id", null)
        .gte("call_started_at", new Date(Date.now() - 24 * 60 * 60_000).toISOString())
        .order("call_started_at", { ascending: false })
        .limit(RECENT_CALL_LIMIT);
      if (error || typeof count !== "number" || !data) throw error ?? new Error("ReadyMode agent mapping response is missing");
      return { rows: data, count };
    },
  });

  const syncLogs = useQuery({
    queryKey: ["readymode-sync-log"],
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("readymode_sync_log").select("id, started_at, finished_at, status, pulled_count, inserted_count, matched_count, error_message")
        .order("started_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      if (!data) throw new Error("ReadyMode synclog response is missing");
      return data as unknown as SyncLog[];
    },
  });

  const ingestHealth = useQuery({
    queryKey: ["readymode-ingest-health"],
    enabled: tab === "settings" || tab === "seats",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_readymode_ingest_health").select("current_mode, webhook_enabled, ingest_24h, ingest_total, last_ingest_at, status")
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as unknown as IngestHealth | null;
    },
  });

  const dormantSeats = useQuery({
    queryKey: ["readymode-dormant-seats"],
    enabled: tab === "seats",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_dormant_dialer_seats").select("agent_id, agent_name, email, status, is_inactive, is_deactivated, calls_last_30d, last_call_at");
      if (error) throw error;
      if (!data) throw new Error("ReadyMode dormantseat response is missing");
      return data as unknown as DormantSeat[];
    },
  });

  const strikeStandings = useQuery({
    queryKey: ["readymode-strike-standings"],
    enabled: tab === "seats" || tab === "agents",
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_strike_summary")
        .select("agent_id, agent_name, active_count, active_warnings, active_minor, active_major, active_terminal, standing");
      if (error) throw error;
      if (!data) throw new Error("ReadyMode strikestanding response is missing");
      return data as unknown as StrikeStanding[];
    },
  });

  const settingsByKey = useMemo(() => {
    const m: Record<string, Setting> = {};
    for (const s of settings.data ?? []) m[s.key] = s;
    return m;
  }, [settings.data]);

  const syncEnabled = settingsByKey.readymode_sync_enabled?.value === "true";
  const authMode = settingsByKey.readymode_auth_mode?.value || "browser_login";
  const hasApiCredentials = !!settingsByKey.readymode_api_base_url?.value && !!settingsByKey.readymode_api_key?.value;
  const hasBrowserLoginSync = authMode === "browser_login" && !!settingsByKey.readymode_api_base_url?.value;
  const hasCredentials = hasApiCredentials || hasBrowserLoginSync;

  const webhookSecret = settingsByKey.readymode_webhook_secret?.value ?? "";
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL ?? "https://xrzweoneiieddzxogewk.supabase.co";
  const webhookUrl = webhookSecret
    ? `${supabaseUrl}/functions/v1/readymode-ingest?secret=${encodeURIComponent(webhookSecret)}`
    : "";

  const strikesByAgentId = useMemo(() => {
    const m: Record<string, StrikeStanding> = {};
    if (strikeStandings.isSuccess) {
      for (const s of strikeStandings.data) if (s.agent_id) m[s.agent_id] = s;
    }
    return m;
  }, [strikeStandings.data, strikeStandings.isSuccess]);

  const seats = dormantSeats.isSuccess ? dormantSeats.data : [];
  const terminatedDormants = seats.filter((s) => s.status === "terminated" || s.is_deactivated);
  const currentSeats = seats.filter((s) => s.status !== "terminated" && !s.is_deactivated);
  const inactiveDormants = currentSeats.filter((s) => s.is_inactive);
  const activeDormants = currentSeats.filter((s) => !s.is_inactive && s.calls_last_30d === 0);
  const mapping = unmappedAgentCalls.isSuccess ? unmappedAgentCalls.data : null;
  const unmappedNames = [...new Set(mapping?.rows.flatMap(({ agent_raw }) => agent_raw ? [agent_raw] : []) ?? [])];
  const cancellationText = terminatedDormants.length ? [
    `Please remove these ${terminatedDormants.length} dialer licenses from my Galaxy Financial subscription effective immediately. These agents have been terminated.`,
    ...terminatedDormants.map((s, i) => `${i + 1}. ${s.agent_name} (${s.email ?? "no email"})`),
    "Please confirm the updated seat count on the next billing cycle.",
  ].join("\n") : "";

  async function copyText(value: string, confirmation: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(confirmation);
    } catch {
      toast.error("Copy failed");
    }
  }

  async function saveSettings() {
    if (!settings.isSuccess) return;
    setPendingAction("save");
    try {
      const updates = Object.entries(editValues).map(([key, value]) => ({
        key, value, updated_at: new Date().toISOString(),
      }));
      if (updates.length === 0) { toast.info("No changes"); return; }
      const { error } = await supabase
        .from("system_settings")
        .upsert(updates, { onConflict: "key" });
      if (error) throw error;
      toast.success(`Saved ${updates.length} setting(s)`);
      setEditValues({});
      qc.invalidateQueries({ queryKey: ["readymode-settings"] });
    } catch (e: unknown) {
      toast.error(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setPendingAction(null); }
  }

  async function syncNow() {
    setPendingAction("sync");
    try {
      const { data, error } = await supabase.functions.invoke("readymode-sync");
      if (error) throw error;
      const d = data as { ok?: boolean; pulled?: number; inserted?: number; matched?: number; error?: string; skipped?: boolean; source?: string; pages_fetched?: number | null };
      if (d?.skipped) toast.info("Call sync is off. Turn it on in Settings to import calls.");
      else if (d?.ok) toast.success(`Synced ${d.pulled ?? 0} calls via ${d.source ?? "ReadyMode"} · ${d.inserted ?? 0} upserted · ${d.matched ?? 0} matched`);
      else toast.error(`Sync failed: ${d?.error ?? "unknown"}`);
      qc.invalidateQueries({ queryKey: ["readymode-today"] });
      qc.invalidateQueries({ queryKey: ["readymode-today-total"] });
      qc.invalidateQueries({ queryKey: ["readymode-unmapped-agent-calls-24h"] });
      qc.invalidateQueries({ queryKey: ["readymode-ingest-health"] });
      qc.invalidateQueries({ queryKey: ["readymode-agents-today"] });
      qc.invalidateQueries({ queryKey: ["readymode-sync-log"] });
    } catch (e: unknown) {
      toast.error(`Sync failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setPendingAction(null); }
  }

  const lastSync = syncLogs.isSuccess ? syncLogs.data.find((l) => l.status === "ok" && l.error_message !== "sync disabled") : undefined;
  const latestRun = syncLogs.isSuccess ? syncLogs.data[0] : undefined;
  const lastError = latestRun?.status === "error" ? latestRun : undefined;
  const syncRecency = lastSync?.finished_at
    ? `Last successful sync ${formatDistanceToNow(parseISO(lastSync.finished_at), { addSuffix: true })}.`
    : syncLogs.isPending ? "Checking sync history…"
      : syncLogs.isSuccess ? "No successful sync in the recent history." : "Sync history is unavailable.";

  return (
    <div className="page-enter px-4 sm:px-6 pb-24 space-y-5">
      <PageHeader
        eyebrow="Dialer"
        eyebrowIcon={<Phone className="h-3 w-3" />}
        title="ReadyMode calls"
        subtitle={syncRecency}
        accent="cyan"
        primaryAction={
          <div role="group" aria-label="Dialer actions" className="flex flex-wrap gap-2">
            <Button asChild>
              <a href="https://apexfinancial.readymode.com/" target="_blank" rel="noopener noreferrer">
                Open dialer <ExternalLink className="size-4" aria-hidden />
                <span className="sr-only"> in a new tab</span>
              </a>
            </Button>
            <Button onClick={syncNow} disabled={busy} variant="outline" size="sm">
              <RefreshCw aria-hidden className={pendingAction === "sync" ? "size-4 animate-spin" : "size-4"} />
              {pendingAction === "sync" ? "Syncing…" : "Sync now"}
            </Button>
          </div>
        }
      />

      <FeedNotice label="Sync history" feed={syncLogs} />
      {lastError && (
        <GlassCard className="p-4 border-l-4 border-rose-500">
          <div className="flex items-start gap-3">
            <XCircle className="h-5 w-5 text-rose-500 shrink-0" />
            <div className="text-sm">
              <p className="font-semibold text-rose-500 dark:text-rose-400">Latest sync failed</p>
              <p className="text-muted-foreground mt-1">{lastError.error_message ?? "unknown"}</p>
              <p className="text-xs text-muted-foreground mt-1">{format(parseISO(lastError.started_at), "PPp")}</p>
            </div>
          </div>
        </GlassCard>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="ReadyMode sections" className="flex-wrap overflow-visible sm:flex-nowrap">
          <TabsTrigger value="calls"><Phone className="mr-1.5 size-4" />Today's calls</TabsTrigger>
          <TabsTrigger value="agents"><Activity className="mr-1.5 size-4" />Agents</TabsTrigger>
          <TabsTrigger value="seats"><Users className="mr-1.5 size-4" />Seats</TabsTrigger>
          <TabsTrigger value="logs"><Clock className="mr-1.5 size-4" />Sync history</TabsTrigger>
          <TabsTrigger value="settings"><Settings className="mr-1.5 size-4" />Settings</TabsTrigger>
        </TabsList>

        {/* SEATS — dormant cancellation roster + active dialer leaderboard */}
        <TabsContent value="seats" className="mt-4 space-y-3">
          <FeedNotice label="Dialer seat roster" feed={dormantSeats} />
          <FeedNotice label="Strike standings" feed={strikeStandings} />
          {dormantSeats.isSuccess && <GlassCard className="p-5 border-l-4 border-rose-500/60">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold">
                  Seats to cancel ({terminatedDormants.length})
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  These agents have left and still have a dialer login. Copy the list to request cancellation from your ReadyMode representative.
                </p>
              </div>
              <Button onClick={() => void copyText(cancellationText, "Cancellation text copied")} disabled={!cancellationText} size="sm">
                <Copy className="h-3.5 w-3.5 mr-1.5" />
                Copy cancellation text
              </Button>
            </div>

            {terminatedDormants.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-7 w-7 text-emerald-500" />}
                title="No terminated agents on the dialer subscription"
                description="The loaded seat roster has no terminated agents."
              />
            ) : (
              <div className="mt-4 space-y-2">
                {terminatedDormants.map((s) => {
                  const strike = strikesByAgentId[s.agent_id];
                  return (
                    <div key={s.agent_id} className="flex items-center gap-3 p-2.5 rounded border border-border/40 bg-background/40">
                      <XCircle className="h-4 w-4 text-rose-500 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold truncate">{s.agent_name}</p>
                        <p className="text-xs text-muted-foreground truncate">{s.email ?? "(no email)"} · status: {s.status ?? "—"}</p>
                      </div>
                      {strike && strike.active_count > 0 && (
                        <Badge variant="outline" className="text-[11px] bg-amber-500/10 text-amber-500 border-amber-500/40">
                          <ShieldAlert className="h-3 w-3 mr-1" />
                          {strike.active_count} active strike{strike.active_count > 1 ? "s" : ""}
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-[11px]">
                        last call: {s.last_call_at ? formatDistanceToNow(parseISO(s.last_call_at), { addSuffix: true }) : "never"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>}

          {inactiveDormants.length > 0 && (
            <GlassCard className="p-5 border-l-4 border-amber-500/60">
              <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold mb-3">
                Inactive agents to review ({inactiveDormants.length})
              </p>
              <div className="space-y-2">
                {inactiveDormants.map((s) => (
                  <div key={s.agent_id} className="flex items-center gap-3 p-2.5 rounded border border-border/40 bg-background/40">
                    <AlertCircle className="h-4 w-4 text-amber-500 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold truncate">{s.agent_name}</p>
                      <p className="text-xs text-muted-foreground truncate">{s.email ?? "(no email)"} · marked inactive</p>
                    </div>
                    <Badge variant="outline" className="text-[11px]">
                      {s.calls_last_30d} calls / 30d
                    </Badge>
                  </div>
                ))}
              </div>
            </GlassCard>
          )}

          {activeDormants.length > 0 && ingestHealth.data?.ingest_total ? (
            <GlassCard className="p-5 border-l-4 border-orange-500/60">
              <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold mb-3">
                Active agents with no calls in 30 days ({activeDormants.length})
              </p>
              <p className="text-xs text-muted-foreground mb-3">
                Review seat usage with each agent before changing access.
              </p>
              <div className="space-y-2">
                {activeDormants.map((s) => {
                  const strike = strikesByAgentId[s.agent_id];
                  return (
                    <div key={s.agent_id} className="flex items-center gap-3 p-2.5 rounded border border-border/40 bg-background/40">
                      <Phone className="h-4 w-4 text-orange-500 shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold truncate">{s.agent_name}</p>
                        <p className="text-xs text-muted-foreground truncate">{s.email ?? "(no email)"}</p>
                      </div>
                      {strike && (
                        <Badge variant="outline" className="text-[11px]">
                          {strike.standing}
                        </Badge>
                      )}
                      <Button asChild size="sm" variant="ghost">
                        <a href={`/dashboard/strikes?agent=${s.agent_id}`}>
                          <ShieldAlert className="h-3.5 w-3.5 mr-1" />
                          Strike
                        </a>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </GlassCard>
          ) : null}
        </TabsContent>

        {/* SETTINGS */}
        <TabsContent value="settings" className="mt-4 space-y-3">
          <FeedNotice label="ReadyMode settings" feed={settings} />
          <FeedNotice label="Webhook ingest health" feed={ingestHealth} />
          <div className="grid gap-3 sm:grid-cols-3">
            <StatusTile label="Call sync" feed={settings} healthy={hasCredentials && syncEnabled}
              value={!syncEnabled ? "Off" : hasCredentials ? "Enabled" : "Check setup"} />
            <StatusTile label="Webhook" feed={ingestHealth} healthy={ingestHealth.data?.webhook_enabled === true}
              value={ingestHealth.data?.webhook_enabled ? "Enabled" : "Off"} />
            <StatusTile label="Calls received in 24h" feed={ingestHealth} healthy={(ingestHealth.data?.ingest_24h ?? 0) > 0}
              value={String(ingestHealth.data?.ingest_24h ?? 0)} />
          </div>
          <details className="rounded-lg border border-border bg-card px-4">
            <summary className="cursor-pointer py-3 font-semibold">Connection setup</summary>
            <p className="pb-4 text-sm text-muted-foreground">
              For the Galaxy manager account, enter the ReadyMode account URL, choose Manager login and turn on Call sync.
              Save your changes, then select Sync now to import recent calls.
            </p>
          </details>

          {/* Webhook URL — preferred ingest path (real-time) */}
          <GlassCard className="p-5 border-l-4 border-info/30">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
                  <Webhook className="h-3 w-3" /> Webhook connection
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  In ReadyMode Admin, open Integrations, then Webhooks. Paste the URL and choose “on disposition” to send completed calls to Galaxy.
                </p>
              </div>
              <Button onClick={() => void copyText(webhookUrl, "Webhook URL copied")} disabled={!settings.isSuccess || !webhookUrl} size="sm" variant="outline">
                <Copy className="h-3.5 w-3.5 mr-1.5" />
                Copy URL
              </Button>
            </div>
            {settings.isSuccess && webhookUrl && (
              <details className="mt-2">
                <summary className="cursor-pointer py-2 text-sm">Show URL for manual copy</summary>
                <Input aria-label="Private webhook URL" value={webhookUrl} readOnly onFocus={(e) => e.target.select()} />
              </details>
            )}
            {settings.isSuccess && !webhookUrl && <p className="mt-3 text-sm text-muted-foreground">Add a webhook secret to generate the URL.</p>}
            {ingestHealth.isSuccess && ingestHealth.data && (
              <p className="text-xs text-muted-foreground mt-3 pt-3 border-t border-border/40">
                Bot mode: <span className="font-mono">{ingestHealth.data.current_mode}</span> · status: <span className="font-mono">{ingestHealth.data.status}</span> · ingests 24h: <span className="font-mono">{ingestHealth.data.ingest_24h}</span> · total: <span className="font-mono">{ingestHealth.data.ingest_total}</span>
                {ingestHealth.data.last_ingest_at && <> · last: {formatDistanceToNow(parseISO(ingestHealth.data.last_ingest_at), { addSuffix: true })}</>}
              </p>
            )}
          </GlassCard>

          {settings.isSuccess && <GlassCard data-deployment-form="readymode-settings" aria-busy={busy} className="p-5 space-y-3">
            {CONNECTION_SETTINGS.map(({ key: k, label, secret, options, defaultValue }) => {
              const saved = settingsByKey[k]?.value || defaultValue || "";
              const value = editValues[k] ?? saved;
              function edit(nextValue: string) {
                setEditValues((previous) => {
                  const next = { ...previous };
                  if (nextValue === saved) delete next[k];
                  else next[k] = nextValue;
                  return next;
                });
              }
              return (
                <div key={k}>
                  <Label htmlFor={k}>{label}</Label>
                  {options ? (
                    <select id={k} name={k} disabled={busy} value={value}
                      className="mt-1 block min-h-11 w-full rounded-md border border-input bg-background px-3 text-base"
                      onChange={(e) => edit(e.target.value)}>
                      {saved && !options.some((option) => option.value === saved) && <option value={saved}>{saved}</option>}
                      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  ) : (
                    <Input id={k} name={k} type={secret ? "password" : "text"} disabled={busy}
                      value={value} className="mt-1" onChange={(e) => edit(e.target.value)} />
                  )}
                  {settingsByKey[k]?.updated_at && (
                    <p className="text-[11px] text-muted-foreground mt-1">
                      updated {formatDistanceToNow(parseISO(settingsByKey[k].updated_at), { addSuffix: true })}
                    </p>
                  )}
                </div>
              );
            })}
            <div className="pt-3 border-t border-border/40 flex justify-end gap-2">
              <Button variant="ghost" disabled={busy || !settingsDirty} onClick={() => setEditValues({})}>Discard changes</Button>
              <Button onClick={saveSettings} disabled={busy || Object.keys(editValues).length === 0}>
                {pendingAction === "save" && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Save changes
              </Button>
            </div>
          </GlassCard>}
        </TabsContent>

        {/* TODAY'S CALLS */}
        <TabsContent value="calls" className="mt-4 space-y-2">
          {dailyTotal.isSuccess && <RaceMeter title="Today’s dialing milestones" tone="blue" value={dailyTotal.data} target={Math.max(25, Math.ceil(dailyTotal.data / 25) * 25)}
            detail={dailyTotal.data > 0 && dailyTotal.data % 25 === 0 ? "Call milestone reached · synced calls today" : "Every 25 synced calls earns a milestone"} />}
          <DialerWarmup />
          <FeedNotice label="Daily call total" feed={dailyTotal} />
          {calls.isPending ? <SkelList /> : !calls.isSuccess ? <FeedNotice label="Recent calls" feed={calls} />
          : calls.data.length === 0 ? (
            <EmptyState
              icon={<Phone className="h-7 w-7" />}
              title="No calls synced today"
              description="Select Sync now to check for new calls, or open Settings to review the connection."
              actions={<Button variant="outline" onClick={() => setTab("settings")}>Open settings</Button>}
            />
          ) : (
            <RecentCalls calls={calls.data} dailyTotal={dailyTotal.isSuccess ? dailyTotal.data : undefined} />
          )}
        </TabsContent>

        {/* PER-AGENT */}
        <TabsContent value="agents" className="mt-4 space-y-2">
          <FeedNotice label="Agent mapping" feed={unmappedAgentCalls} />
          {mapping && mapping.count > 0 && (
            <GlassCard className="p-4 border-l-4 border-amber-500">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-amber-500 shrink-0" />
                <div className="text-sm">
                  <p className="font-semibold text-amber-600 dark:text-amber-400">{mapping.count} calls were not matched to agents</p>
                  <p className="mt-1 text-muted-foreground">{unmappedNames.length ? `Names on recent calls: ${unmappedNames.join(", ")}.` : "Recent unmatched calls have no dialer user name."}</p>
                </div>
              </div>
            </GlassCard>
          )}
          <FeedNotice label="Strike standings" feed={strikeStandings} />
          {agents.isPending ? <SkelList /> : !agents.isSuccess ? <FeedNotice label="Per-agent activity" feed={agents} /> :
            agents.data.length === 0 ? (
              <EmptyState icon={<Activity className="h-7 w-7" />} title="No dialer activity today" />
            ) : agents.data.map((a, i) => {
              const strike = a.agent_id ? strikesByAgentId[a.agent_id] : undefined;
              return (
                <motion.div key={a.agent_id ?? a.agent_name} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.01, 0.2) }}>
                  <GlassCard className="p-3 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold truncate">{a.agent_name}</p>
                        {strike && strike.active_count > 0 && (
                          <Badge variant="outline" className="text-[11px] bg-amber-500/10 text-amber-500 border-amber-500/40">
                            <ShieldAlert className="h-3 w-3 mr-1" />
                            {strike.active_count} {strike.standing}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {a.calls_today} calls · {a.connects} connects · {a.voicemails} voicemails · {a.no_answers} unanswered
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-2xl font-bold tabular-nums text-primary">{a.hours_called}</p>
                      <p className="text-[11px] uppercase text-muted-foreground">hours on calls</p>
                    </div>
                  </GlassCard>
                </motion.div>
              );
            })
          }
        </TabsContent>

        {/* LOGS */}
        <TabsContent value="logs" className="mt-4 space-y-2">
          {syncLogs.isPending ? <SkelList /> : !syncLogs.isSuccess ? <FeedNotice label="Sync log" feed={syncLogs} /> :
            syncLogs.data.length === 0 ? (
              <EmptyState icon={<Clock className="h-7 w-7" />} title="No sync runs yet" />
            ) : syncLogs.data.map((l) => (
              <GlassCard key={l.id} className="p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    {l.status === "ok" ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> :
                     l.status === "error" ? <XCircle className="h-4 w-4 text-rose-500" /> :
                     <AlertCircle className="h-4 w-4 text-amber-500" />}
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold">
                        {l.status === "ok"
                          ? l.error_message === "sync disabled" ? "Skipped because call sync is off" : `Synced ${l.pulled_count ?? 0} pulled · ${l.inserted_count ?? 0} inserted · ${l.matched_count ?? 0} matched`
                          : l.error_message ?? "running…"}
                      </p>
                      <p className="text-[12px] text-muted-foreground">
                        {format(parseISO(l.started_at), "PPp")}
                        {l.finished_at && <> · took {Math.round((parseISO(l.finished_at).getTime() - parseISO(l.started_at).getTime()) / 1000)}s</>}
                      </p>
                    </div>
                  </div>
                </div>
              </GlassCard>
            ))
          }
        </TabsContent>
      </Tabs>
    </div>
  );
}

const CALLS_PER_PAGE = 20;

function RecentCalls({ calls, dailyTotal }: { calls: CallRow[]; dailyTotal?: number }) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(CALLS_PER_PAGE);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const query = search.trim().toLowerCase();
  const phoneDigits = /^[+()\d.\s-]+$/.test(query) ? query.replace(/\D/g, "") : "";
  const matches = calls.filter((call) => {
    if (!query) return true;
    const fields = [call.lead_first_name, call.lead_last_name, call.lead_phone, call.agent_name, call.disposition, call.campaign_name];
    return fields.filter(Boolean).join(" ").toLowerCase().includes(query)
      || Boolean(phoneDigits && call.lead_phone?.replace(/\D/g, "").includes(phoneDigits));
  });
  const visible = matches.slice(0, limit);

  function changeSearch(value: string) {
    setSearch(value);
    setLimit(CALLS_PER_PAGE);
    setRecordingId(null);
  }

  return (
    <div className="space-y-3">
      <GlassCard className="space-y-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="text-lg font-semibold">Recent calls</h2>
          {dailyTotal !== undefined && <span className="text-sm text-muted-foreground">{dailyTotal.toLocaleString()} calls today</span>}
        </div>
        <Label htmlFor="readymode-call-search">Search the latest {calls.length.toLocaleString()} {calls.length === 1 ? "call" : "calls"}</Label>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id="readymode-call-search" type="search" value={search} className="min-h-11 pl-9"
            placeholder="Try a name, phone or outcome" onChange={(e) => changeSearch(e.target.value)} />
        </div>
        <p role="status" className="text-sm text-muted-foreground">
          {query ? `${matches.length} matching ${matches.length === 1 ? "call" : "calls"}` : "Most recent first"}
          {visible.length < matches.length && ` · Showing ${visible.length} of ${matches.length}`}
        </p>
      </GlassCard>
      {matches.length === 0 && (
        <EmptyState icon={<Search className="size-6" />} title="No matching calls"
          description="Try another name, a few phone digits or a different outcome."
          actions={<Button variant="outline" onClick={() => changeSearch("")}>Clear search</Button>} />
      )}
      {visible.map((call) => {
        const phone = formatPhoneDisplay(call.lead_phone);
        const name = [call.lead_first_name, call.lead_last_name].filter(Boolean).join(" ");
        const title = name || phone || "Unknown caller";
        const expanded = recordingId === call.id;
        return (
          <GlassCard key={call.id} className="p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-48 space-y-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <h3 className="break-words font-semibold">{title}</h3>
                  {call.disposition && <Badge variant="outline">{call.disposition}</Badge>}
                  {call.matched_application_id && <Badge variant="secondary">Application linked</Badge>}
                </div>
                <p className="break-words text-sm text-muted-foreground">
                  {[call.agent_name || "Unassigned agent", call.campaign_name, name && phone].filter(Boolean).join(" · ")}
                </p>
                <p className="text-sm text-muted-foreground">
                  {call.call_started_at ? format(parseISO(call.call_started_at), "h:mm a") : "Time unavailable"}
                  {call.duration_seconds != null && <> · {Math.floor(call.duration_seconds / 60)}m {call.duration_seconds % 60}s</>}
                </p>
              </div>
              <Button size="sm" variant="outline" className="min-h-11" aria-expanded={expanded}
                aria-label={`${expanded ? "Hide" : "Open"} recording for ${title}`}
                onClick={() => setRecordingId(expanded ? null : call.id)}>
                <Headphones aria-hidden />{expanded ? "Hide recording" : "Recording"}
              </Button>
            </div>
            {expanded && <div className="mt-3 border-t border-border pt-3"><CallAudioPlayer callId={call.id} compact /></div>}
          </GlassCard>
        );
      })}
      {visible.length < matches.length && (
        <Button variant="outline" className="min-h-11 w-full" onClick={() => setLimit(limit + CALLS_PER_PAGE)}>
          Show {Math.min(CALLS_PER_PAGE, matches.length - visible.length)} more calls
        </Button>
      )}
    </div>
  );
}

function SkelList() {
  return <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => /* stable-key-allow:skeleton */ <Skeleton key={i} className="h-14 w-full" />)}</div>;
}

function StatusTile({ label, feed, healthy, value }: {
  label: string; feed: FeedQuery; healthy: boolean; value: string;
}) {
  const state = feedState(feed);
  const ok = state === "ready" && healthy;
  const tone = ok ? "text-emerald-500 dark:text-emerald-400"
    : state === "error" || state === "ready" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground";
  return (
    <GlassCard className="p-4 flex items-center justify-between">
      <div>
        <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold">{label}</p>
        <p className={`text-xl font-bold mt-1 ${tone}`}>{state === "ready" ? value : FEED_LABEL[state]}</p>
      </div>
      {ok ? <CheckCircle2 className="h-7 w-7 text-emerald-500 opacity-70" /> : <AlertCircle className={`h-7 w-7 opacity-70 ${tone}`} />}
    </GlassCard>
  );
}

function FeedNotice({ label, feed }: { label: string; feed: FeedQuery }) {
  const state = feedState(feed);
  if (state === "ready") return null;
  return (
    <div role="status" className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
      <span>{label} · {FEED_LABEL[state]}</span>
      {state !== "loading" && <Button size="sm" variant="ghost" aria-label={`Retry ${label.toLowerCase()}`} onClick={() => void feed.refetch()}>Retry</Button>}
    </div>
  );
}
