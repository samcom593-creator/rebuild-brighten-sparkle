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
  ShieldAlert, Copy, Users, Webhook,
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
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { toast } from "sonner";

interface Setting { key: string; value: string; updated_at: string; }
interface CallRow {
  id: string;
  external_call_id: string | null;
  agent_id: string | null;
  agent_name: string | null;
  campaign_name: string | null;
  lead_phone: string | null;
  lead_first_name: string | null;
  lead_last_name: string | null;
  disposition: string | null;
  duration_seconds: number | null;
  recording_url: string | null;
  call_started_at: string | null;
  matched_lead_id: string | null;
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

const SETTING_KEYS = [
  "readymode_api_base_url",
  "readymode_api_key",
  "readymode_account_id",
  "readymode_auth_mode",
  "readymode_sync_enabled",
  "readymode_webhook_secret",
];

export default function ReadyModeIntegration() {
  usePageTitle("ReadyMode · Galaxy");
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const settingsDirty = Object.keys(editValues).length > 0;
  useEffect(() => blockDeploymentRefreshWhile(() => settingsDirty || busy), [settingsDirty, busy]);

  const settings = useQuery({
    queryKey: ["readymode-settings"],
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
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_readymode_today").select("id, agent_id, agent_name, campaign_name, lead_phone, lead_first_name, lead_last_name, disposition, duration_seconds, recording_url, call_started_at, matched_application_id")
        .order("call_started_at", { ascending: false })
        .limit(RECENT_CALL_LIMIT);
      if (error) throw error;
      if (!data) throw new Error("ReadyMode callrow response is missing");
      return data as unknown as CallRow[];
    },
  });

  const dailyTotal = useQuery({
    queryKey: ["readymode-today-total"],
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
    ? `${supabaseUrl}/functions/v1/readymode-ingest?secret=${webhookSecret}`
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
  const inactiveDormants = seats.filter((s) => !s.is_deactivated && s.is_inactive);
  const activeDormants = seats.filter((s) => !s.is_inactive && !s.is_deactivated && s.calls_last_30d === 0);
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
    setBusy(true);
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
    } finally { setBusy(false); }
  }

  async function syncNow() {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("readymode-sync");
      if (error) throw error;
      const d = data as { ok?: boolean; pulled?: number; inserted?: number; matched?: number; error?: string; skipped?: boolean; source?: string; pages_fetched?: number | null };
      if (d?.skipped) toast.info("Sync is disabled — flip readymode_sync_enabled to 'true' first");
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
    } finally { setBusy(false); }
  }

  const lastSync = syncLogs.isSuccess ? syncLogs.data.find((l) => l.status === "ok") : undefined;
  const lastError = syncLogs.isSuccess ? syncLogs.data.find((l) => l.status === "error") : undefined;
  const syncMethod = authMode === "browser_login" ? "manager login" : "API";
  const syncRecency = lastSync?.finished_at
    ? `Last successful sync ${formatDistanceToNow(parseISO(lastSync.finished_at), { addSuffix: true })}.`
    : syncLogs.isSuccess ? "No successful sync is recorded in the recent log." : "Sync history is unavailable.";
  const subtitle = !settings.isSuccess ? "ReadyMode settings are unavailable."
    : hasCredentials && syncEnabled
      ? `Sync enabled via ${syncMethod}. ${syncRecency}`
      : "ReadyMode sync is off or missing connection settings.";

  return (
    <div className="page-enter px-4 sm:px-6 pb-24 space-y-5">
      <PageHeader
        eyebrow="Integration · Dialer"
        eyebrowIcon={<Phone className="h-3 w-3" />}
        title="ReadyMode Sync"
        subtitle={subtitle}
        accent="cyan"
        actions={
          <Button onClick={syncNow} disabled={busy || !settings.isSuccess} variant="outline" size="sm">
            {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <RefreshCw className="h-4 w-4 mr-1.5" />}
            Sync now
          </Button>
        }
      />

      {/* Connection status */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <StatusTile label="Credentials" feed={settings} healthy={hasCredentials && syncEnabled}
          value={hasCredentials && syncEnabled ? authMode === "browser_login" ? "Login" : "API" : syncEnabled ? "Missing" : "Sync off"} />
        <StatusTile label="Webhook" feed={ingestHealth} healthy={ingestHealth.data?.webhook_enabled === true}
          value={ingestHealth.data?.webhook_enabled ? "Live" : "Off"} />
        <StatusTile label="Ingests 24h" feed={ingestHealth} healthy={(ingestHealth.data?.ingest_24h ?? 0) > 0}
          value={String(ingestHealth.data?.ingest_24h ?? 0)} />
        <StatusTile label="Calls today" feed={dailyTotal} healthy={(dailyTotal.data ?? 0) > 0}
          value={String(dailyTotal.data ?? 0)} />
        <StatusTile label="Agent mapping, 24h" feed={unmappedAgentCalls} healthy={mapping?.count === 0}
          value={`${mapping?.count ?? 0} unmapped`} />
        <StatusTile label="Seats to cancel" feed={dormantSeats} healthy={terminatedDormants.length === 0}
          value={String(terminatedDormants.length)} />
      </div>

      <FeedNotice label="Agent mapping" feed={unmappedAgentCalls} />
      <FeedNotice label="Sync history" feed={syncLogs} />
      {lastError && (
        <GlassCard className="p-4 border-l-4 border-rose-500">
          <div className="flex items-start gap-3">
            <XCircle className="h-5 w-5 text-rose-500 shrink-0" />
            <div className="text-sm">
              <p className="font-semibold text-rose-500 dark:text-rose-400">Last sync error</p>
              <p className="text-muted-foreground mt-1">{lastError.error_message ?? "unknown"}</p>
              <p className="text-xs text-muted-foreground mt-1">{format(parseISO(lastError.started_at), "PPp")}</p>
            </div>
          </div>
        </GlassCard>
      )}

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

      <Tabs defaultValue="settings">
        <TabsList>
          <TabsTrigger value="settings"><Settings className="h-3.5 w-3.5 mr-1.5" /> Settings</TabsTrigger>
          <TabsTrigger value="seats"><Users className="h-3.5 w-3.5 mr-1.5" /> Seats {terminatedDormants.length > 0 && <Badge variant="outline" className="ml-1 bg-rose-500/10 text-rose-500 border-rose-500/40">{terminatedDormants.length} cancel</Badge>}</TabsTrigger>
          <TabsTrigger value="calls"><Phone className="h-3.5 w-3.5 mr-1.5" /> Today's calls <Badge variant="outline" className="ml-1">{dailyTotal.isSuccess ? dailyTotal.data : "Unknown"}</Badge></TabsTrigger>
          <TabsTrigger value="agents"><Activity className="h-3.5 w-3.5 mr-1.5" /> Per-agent <Badge variant="outline" className="ml-1">{agents.isSuccess ? agents.data.length : "Unknown"}</Badge></TabsTrigger>
          <TabsTrigger value="logs"><Clock className="h-3.5 w-3.5 mr-1.5" /> Sync log</TabsTrigger>
        </TabsList>

        {/* SEATS — dormant cancellation roster + active dialer leaderboard */}
        <TabsContent value="seats" className="mt-4 space-y-3">
          <FeedNotice label="Dialer seat roster" feed={dormantSeats} />
          <FeedNotice label="Strike standings" feed={strikeStandings} />
          {dormantSeats.isSuccess && <GlassCard className="p-5 border-l-4 border-rose-500/60">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold">
                  Cancel immediately ({terminatedDormants.length})
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  Terminated/deactivated agents who still have <span className="font-mono">has_dialer_login=true</span>. Each one = ~$139/mo wasted at ReadyMode retail. Tap copy → text your account rep.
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
                Verify before cancelling ({inactiveDormants.length}) — inactive but not terminated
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
                Paying but not dialing ({activeDormants.length}) — active agents, 0 calls / 30d
              </p>
              <p className="text-xs text-muted-foreground mb-3">
                These are active hires paying $250/wk for a dialer they aren't using. Either issue a strike, retrain, or stop charging them.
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
          {/* Setup steps — exact path for Sam to wire creds */}
          <GlassCard className="p-5 mb-3">
            <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold mb-3">
              How to wire this up (one time)
            </p>
            <ol className="space-y-2.5 text-sm">
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">1</span>
                <span>
                  ReadyMode manager login is stored as Edge secrets. No API-key paste is required for this account.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">2</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  Keep <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">readymode_auth_mode=browser_login</span>, <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">readymode_api_base_url=https://apexfinancial.readymode.com</span>, and <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">readymode_sync_enabled=true</span>.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">3</span>
                <span>
                  The sync function logs in, pulls <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">/+CCS Reports/call_log/update</span>, normalizes the rows, then upserts calls into Supabase.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">4</span>
                <span>
                  Hit <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">Sync now</span>. Calls land in the "Today's calls" tab immediately and the scheduled job keeps it warm.
                </span>
              </li>
            </ol>
          </GlassCard>

          {/* Webhook URL — preferred ingest path (real-time) */}
          <GlassCard className="p-5 border-l-4 border-info/30">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
                  <Webhook className="h-3 w-3" /> Webhook URL (preferred — real-time)
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  Paste once into <span className="font-mono">ReadyMode Admin → Integrations → Webhooks</span>. Trigger: "on disposition." Every call lands in our DB within 60s of being dispositioned.
                </p>
              </div>
              <Button onClick={() => void copyText(webhookUrl, "Webhook URL copied")} disabled={!settings.isSuccess || !webhookUrl} size="sm" variant="outline">
                <Copy className="h-3.5 w-3.5 mr-1.5" />
                Copy URL
              </Button>
            </div>
            <div className="mt-3 p-2.5 rounded bg-background/60 border border-border/40 font-mono text-[12px] break-all">
              {settings.isSuccess ? webhookUrl || "No webhook secret is on file." : "Webhook URL unavailable."}
            </div>
            {ingestHealth.isSuccess && ingestHealth.data && (
              <p className="text-xs text-muted-foreground mt-3 pt-3 border-t border-border/40">
                Bot mode: <span className="font-mono">{ingestHealth.data.current_mode}</span> · status: <span className="font-mono">{ingestHealth.data.status}</span> · ingests 24h: <span className="font-mono">{ingestHealth.data.ingest_24h}</span> · total: <span className="font-mono">{ingestHealth.data.ingest_total}</span>
                {ingestHealth.data.last_ingest_at && <> · last: {formatDistanceToNow(parseISO(ingestHealth.data.last_ingest_at), { addSuffix: true })}</>}
              </p>
            )}
          </GlassCard>

          {settings.isSuccess && <GlassCard data-deployment-form="readymode-settings" aria-busy={busy} className="p-5 space-y-3">
            {SETTING_KEYS.map((k) => {
              const current = settingsByKey[k]?.value ?? "";
              const isSecret = k.includes("key") || k.includes("secret");
              return (
                <div key={k}>
                  <Label className="text-xs uppercase tracking-wider text-muted-foreground">{k}</Label>
                  <Input
                    name={k}
                    type={isSecret ? "password" : "text"}
                    value={editValues[k] ?? current}
                    onChange={(e) => setEditValues((p) => ({ ...p, [k]: e.target.value }))}
                    placeholder={isSecret ? "••••••••" : k === "readymode_sync_enabled" ? "true / false" : "(value)"}
                    className="mt-1 font-mono text-sm"
                  />
                  {settingsByKey[k]?.updated_at && (
                    <p className="text-[11px] text-muted-foreground mt-1">
                      updated {formatDistanceToNow(parseISO(settingsByKey[k].updated_at), { addSuffix: true })}
                    </p>
                  )}
                </div>
              );
            })}
            <div className="pt-3 border-t border-border/40 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setEditValues({})}>Reset</Button>
              <Button onClick={saveSettings} disabled={busy || Object.keys(editValues).length === 0}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Save {Object.keys(editValues).length} change(s)
              </Button>
            </div>
            <p className="text-xs text-muted-foreground pt-2 border-t border-border/40">
              The edge function at <span className="font-mono"> supabase/functions/readymode-sync</span> uses ReadyMode's authenticated call-log JSON endpoint for this account, with API-key mode kept as a future fallback.
            </p>
          </GlassCard>}
        </TabsContent>

        {/* TODAY'S CALLS */}
        <TabsContent value="calls" className="mt-4 space-y-2">
          <FeedNotice label="Daily call total" feed={dailyTotal} />
          {calls.isPending ? <SkelList /> : !calls.isSuccess ? <FeedNotice label="Recent calls" feed={calls} />
          : calls.data.length === 0 ? (
            <EmptyState
              icon={<Phone className="h-7 w-7" />}
              title="No calls synced today"
              description="Once credentials are in place and sync_enabled='true', calls land here as they happen."
              actions={<Button onClick={syncNow} disabled={busy}><RefreshCw className="h-4 w-4 mr-1.5" /> Sync now</Button>}
            />
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                Showing {calls.data.length} recent calls{dailyTotal.isSuccess ? ` of ${dailyTotal.data} today` : ""}
              </p>
              {calls.data.map((c, i) => (
                <motion.div
                  key={c.id}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i * 0.01, 0.2) }}
                >
                  <GlassCard className="p-3 flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold truncate">
                          {[c.lead_first_name, c.lead_last_name].filter(Boolean).join(" ") || c.lead_phone || "(unknown)"}
                        </p>
                        {c.disposition && <Badge variant="outline" className="text-[11px]">{c.disposition}</Badge>}
                        {c.matched_application_id && <Badge variant="outline" className="text-[11px] bg-emerald-500/10 text-emerald-500 dark:text-emerald-400 border-emerald-500/40">App linked</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground truncate">
                        {c.agent_name ?? "(unassigned)"} · {c.campaign_name ?? "—"} · {c.lead_phone ?? "—"}
                      </p>
                      <p className="text-[12px] text-muted-foreground">
                        {c.call_started_at ? format(parseISO(c.call_started_at), "h:mm a") : "—"}
                        {c.duration_seconds != null && <> · {Math.floor(c.duration_seconds / 60)}m {c.duration_seconds % 60}s</>}
                      </p>
                    </div>
                    <div className="w-full sm:w-72 sm:shrink-0">
                      <CallAudioPlayer callId={c.id} compact />
                    </div>
                  </GlassCard>
                </motion.div>
              ))}
            </>
          )}
        </TabsContent>

        {/* PER-AGENT */}
        <TabsContent value="agents" className="mt-4 space-y-2">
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
                        {a.calls_today} calls · {a.connects} connects · {a.voicemails} VM · {a.no_answers} NA
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-2xl font-bold tabular-nums text-primary">{a.hours_called}</p>
                      <p className="text-[11px] uppercase text-muted-foreground">pages called</p>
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
                      <p className="text-sm font-semibold truncate">
                        {l.status === "ok"
                          ? `Synced ${l.pulled_count ?? 0} pulled · ${l.inserted_count ?? 0} inserted · ${l.matched_count ?? 0} matched`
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
