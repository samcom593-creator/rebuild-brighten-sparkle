import { formatTeamScore, teamScore } from "@/lib/teamScore";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useRealtimeTable } from "@/shared/realtime/useRealtimeTable";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { useDemoNumberFields } from "@/hooks/useDemoNumberFields";
import { agencyDemoFields, applyAgencyDemo } from "@/lib/productionDemoModels";
import { summarizeVantageDays, type VantageDay } from "@/lib/vantageProductionApi";
import { resolveBrand } from "@/config/brand";
import "./dashboard-content.css";

const BRAND = resolveBrand();

// TOTAL IMO BY AGENCY — Agent Cloud's home-dashboard block. APEX (your direct
// book) vs each sub-agency (Vantage = KJ Vaughn's team), rolled up from the real
// hierarchy via v_imo_by_agency. Shared by the Home dashboard and Production.
type Row = {
  agency: string;
  is_primary: boolean;
  policies: number;
  alp: number;
  alp_mtd?: number;
  policies_mtd?: number;
  policies_30d?: number;
  alp_30d?: number;
  // Your (IMO owner) estimated override on each sub-agency's production —
  // owner comp minus that agency's head comp (Vantage: 120−105 = 15%). 0 on
  // your own APEX book, whose direct+team earnings live in the scoreboard.
  owner_override_pct?: number;
  est_owner_override_alp?: number;
  est_owner_override_mtd?: number;
  est_owner_override_30d?: number;
};

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return `$${Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

type ImoByAgencyProps = { start?: string; end?: string; windowLabel?: string; hideTitle?: boolean };

export function ImoByAgency(props: ImoByAgencyProps = {}) {
  const { user, isAdmin, isLoading } = useAuth();
  const { isPreviewing } = useRolePreview();
  // Keep agency-wide production, owner estimates, demo fields, and realtime
  // readers unmounted until this account's real admin access has resolved.
  if (!user || !isAdmin || isLoading || isPreviewing) return null;
  return <ImoByAgencyContent key={user.id} {...props} viewerId={user.id} />;
}

function ImoByAgencyContent({
  start,
  end,
  windowLabel,
  hideTitle = false,
  viewerId,
}: ImoByAgencyProps & { viewerId: string }) {
  // OWNER-ONLY. This card is the whole IMO's production plus Sam's personal
  // override on each sub-agency — agency-wide ALP and owner comp. It was
  // rendering for every signed-in agent, because /dashboard has no admin gate
  // and AgentCloudHome mounted this unconditionally, so a rank-and-file agent
  // saw "Total IMO by Agency · $151,930 ALP · $9,823 your override".
  //
  // Gated here rather than at each of the three render sites (AgentCloudHome,
  // AgentCommandDashboard, Finances) so a fourth mount cannot reintroduce the
  // leak. Returning null before the query also means a non-admin never even
  // requests the data.
  const queryClient = useQueryClient();
  const exactWindow = Boolean(start && end);
  const phoenixToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const apiStart = start?.slice(0, 10) ?? `${phoenixToday.slice(0, 7)}-01`;
  const apiEnd = end?.slice(0, 10) ?? phoenixToday;
  // Whole-object (no `data = []` destructure default): the Agent Cloud detail
  // disclosure keyed off vantageDays.length, so a dead snapshots read silently
  // omitted the Vantage breakdown. vantageQuery.isError now surfaces it.
  const vantageQuery = useQuery({
    queryKey: ["vantage-api-production", viewerId, apiStart, apiEnd],
    staleTime: 60_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      const base = supabase.from("production_external_daily_snapshots" as never)
        .select("business_date, reported_alp, reported_policies, updated_at, metadata")
        .eq("source", "agentcloud_production_api").eq("agency_name", "Vantage Financial")
        .gte("business_date", apiStart)
        .abortSignal(signal);
      // A passed window is end-exclusive (scoreboardWindow): .lte added the next day's snapshot.
      // The summary window ends today, inclusive.
      const { data, error } = await (exactWindow ? base.lt("business_date", apiEnd) : base.lte("business_date", apiEnd));
      if (error) throw error;
      return (data ?? []) as unknown as VantageDay[];
    },
  });
  const vantageDays = vantageQuery.data ?? [];
  const vantageApi = summarizeVantageDays(vantageDays);
  const imoQuery = useQuery({
    queryKey: ["imo-by-agency", viewerId, start ?? "summary", end ?? "summary"],
    staleTime: 60_000,
    retry: 1,
    retryDelay: 4_000,
    queryFn: async ({ signal }) => {
      if (start && end) {
        const { data, error } = await supabase.rpc("imo_by_agency_period" as never, {
          p_start: start,
          p_end: end,
        } as never).abortSignal(signal);
        if (error) throw error;
        return (data ?? []) as unknown as Row[];
      }
      const { data, error } = await supabase
        .from("v_imo_by_agency")
        .select("agency, is_primary, policies, alp, alp_mtd, policies_mtd, policies_30d, alp_30d, owner_override_pct, est_owner_override_alp, est_owner_override_mtd, est_owner_override_30d")
        .order("alp", { ascending: false })
        .abortSignal(signal);
      if (error) throw error;
      return (data ?? []) as Row[];
    },
  });
  const demo = useDemoNumberFields({
    scopeKey: `agency:${exactWindow ? `${start}:${end}` : `summary:${phoenixToday}`}`,
    label: `Agency breakdown · ${exactWindow ? windowLabel ?? "selected dates" : "current summary"}`,
    fields: agencyDemoFields(imoQuery.data ?? [], exactWindow),
  });
  const imo = demo.isDemo ? applyAgencyDemo(imoQuery.data ?? [], demo.values) : imoQuery.data ?? [];

  const invalidateProduction = () => {
    queryClient.invalidateQueries({ queryKey: ["vantage-api-production", viewerId] }, { cancelRefetch: false });
    // MP-431: cancelRefetch:false — an in-flight heavy call is reused, never
    // aborted and re-issued while the database still runs the abandoned one.
    queryClient.invalidateQueries({ queryKey: ["imo-by-agency", viewerId] }, { cancelRefetch: false });
    queryClient.invalidateQueries({ queryKey: ["crm-today-production"] }, { cancelRefetch: false });
    queryClient.invalidateQueries({ queryKey: ["apex-home-dashboard"] }, { cancelRefetch: false });
    queryClient.invalidateQueries({ queryKey: ["scoped-production-scoreboard"] }, { cancelRefetch: false });
  };
  // COALESCED (2026-08-31, MP-361). invalidateProduction() refetches four
  // query keys, and this component mounts at three render sites. Undebounced,
  // a `deals` write burst (measured: 11 rows in one second) multiplied into 27
  // identical GET /v_imo_by_agency requests inside a single second in the edge
  // logs. That view costs ~1.9s per read, so the burst queued past the 8s
  // statement timeout: 195 of 269 reads failed with 57014 in 24h, and the
  // public landing_* RPCs 500'd as collateral in the same windows.
  //
  // 750ms is longer than the measured burst spacing (11 rows/s ~= 90ms apart)
  // and short enough to stay live. Safe here specifically because
  // invalidateProduction takes no arguments — it cannot lose a payload.
  //
  // MEASURED, not assumed: of these four tables only `deals` is currently a
  // live driver. `agentlink_book` is NOT in the supabase_realtime publication
  // at all, so its subscription has never fired; production_external_deals and
  // production_external_daily_snapshots are in the publication but had zero
  // writes in the last 48h. They are coalesced anyway so that a future bulk
  // load into any of them cannot reopen this.
  const COALESCE_MS = 750;
  useRealtimeTable({ table: "deals", channelSuffix: "imo-agency", coalesceMs: COALESCE_MS }, invalidateProduction);
  useRealtimeTable({ table: "agentlink_book", channelSuffix: "imo-agency", coalesceMs: COALESCE_MS }, invalidateProduction);
  useRealtimeTable(
    { table: "production_external_daily_snapshots", channelSuffix: "imo-agency", coalesceMs: COALESCE_MS },
    invalidateProduction,
  );
  useRealtimeTable(
    { table: "production_external_deals", channelSuffix: "imo-agency", coalesceMs: COALESCE_MS },
    invalidateProduction,
  );

  // What the agency totals deliberately leave out: deals with no agent identity on the roster, and deals by
  // producers excluded from the roster (e.g. external Ayro placeholders). Shown, never summed in.
  const excStart = start?.slice(0, 10) ?? `${phoenixToday.slice(0, 7)}-01`;
  const excEnd = end?.slice(0, 10) ?? new Date(Date.parse(`${phoenixToday}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  // Whole-object (no `data = []` default): the "Not counted in the agency
  // totals" note is gated on exceptions.length, so a dead
  // production_attribution_exceptions read silently hid attribution gaps.
  // exceptionsQuery.isError now surfaces the failure instead.
  const exceptionsQuery = useQuery({
    queryKey: ["production-attribution-exceptions", viewerId, excStart, excEnd],
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc("production_attribution_exceptions" as never, { p_start: excStart, p_end: excEnd } as never).abortSignal(signal);
      if (error) throw error;
      return (data ?? []) as unknown as Array<{ kind: string; policies: number; alp: number; largest_label: string; largest_alp: number }>;
    },
  });
  const exceptions = exceptionsQuery.data ?? [];

  // Loading, a failed read and an empty window used to all render nothing, so the block
  // vanished from Home with no word of why (the Day period makes empty windows common).
  if (imo.length === 0) {
    const note = imoQuery.isPending
      ? "Loading agency totals…"
      : imoQuery.isError
        ? `Agency totals did not load: ${(imoQuery.error as Error)?.message ?? "unknown error"}`
        : `${formatTeamScore(0)} team score · No production in this window.`;
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs" role="status">
        <span className={imoQuery.isError ? "text-destructive" : "text-muted-foreground"}>{note}</span>
        {imoQuery.isError && (
          <button type="button" className="rounded-md border border-border px-2 py-1 font-medium text-foreground hover:bg-muted" onClick={() => void imoQuery.refetch()}>
            Try again
          </button>
        )}
      </div>
    );
  }

  const max = Math.max(1, ...imo.map((a) => teamScore(a.alp)));
  const periodTotal = imo.reduce((sum, agency) => sum + (exactWindow ? agency.alp : agency.alp_mtd ?? 0), 0);
  const periodLabel = exactWindow ? (windowLabel ?? "Selected period") : "Calendar MTD";
  const ovrOf = (a: Row) => (exactWindow ? a.est_owner_override_alp : a.est_owner_override_mtd) ?? 0;
  const overrideTotal = imo.reduce((sum, a) => sum + ovrOf(a), 0);

  return (
    <div className="agency-production">
      <div className="agency-production__headline">
        {/* Home titles this block itself and shows the window once; it passes hideTitle. */}
        {!hideTitle && <h3 className="money-board__title">Total IMO by agency</h3>}
        {demo.isDemo && <Badge variant="outline" role="status">Demo figures</Badge>}
        <p className="agency-production__total">{formatTeamScore(periodTotal)}<span>Team score</span></p>
        <p className="money-board__note">{periodLabel}</p>
        {overrideTotal > 0 && <p className="agency-production__override">{fmt(overrideTotal)} <span>estimated override</span></p>}
      </div>
      <Card>
        <CardContent className="p-0">
          {imo.map((a) => (
            <div key={a.agency} className="agency-production__row">
              <div className="agency-production__row-heading">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {/* The primary book's row carries the database name, which still reads
                      APEX after the rename; the scoreboard above calls the same book Galaxy. */}
                  {a.is_primary ? BRAND.legalName : a.agency}
                  {a.is_primary && <Badge variant="outline" className="border-primary/30 bg-primary/15 text-primary text-xs">MINE</Badge>}
                </span>
                <span className="agency-production__amount">{formatTeamScore(a.alp)}<span>{exactWindow ? "Team score" : "All-time team score"}</span></span>
              </div>
              <div className="agency-production__bar" aria-hidden="true">
                <div style={{ width: `${(teamScore(a.alp) / max) * 100}%` }} />
              </div>
              {exactWindow ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  {a.policies.toLocaleString()} policies · {windowLabel ?? "selected period"}
                </p>
              ) : (
                <div className="mt-2 text-sm text-muted-foreground">
                  <p>{(a.policies_30d ?? 0).toLocaleString()} policies · {formatTeamScore(a.alp_30d)} team score in last 30 days</p>
                  <p>{(a.policies_mtd ?? 0).toLocaleString()} policies · {formatTeamScore(a.alp_mtd)} team score this month</p>
                </div>
              )}
              {(a.owner_override_pct ?? 0) > 0 && (
                <p className="mt-2 text-sm font-medium text-tone-cool">
                  Est. override: {fmt(ovrOf(a))} {exactWindow ? "this window" : "MTD"}
                </p>
              )}
              {a.agency === "Vantage Financial" && vantageQuery.isError && (
                <p className="mt-2 text-[12px] text-destructive" role="alert">
                  Agent Cloud detail did not load. The agency total above still stands.
                </p>
              )}
              {a.agency === "Vantage Financial" && vantageDays.length > 0 && (
                <details className="money-board__details">
                  <summary>
                    Agent Cloud · {fmt(vantageApi.placed)} placed · {vantageApi.producers.length} producers
                  </summary>
                  <p className="mt-2">API coverage: {vantageApi.start} – {vantageApi.end}. Verified {new Date(vantageApi.updatedAt).toLocaleString()}.</p>
                  <p>{demo.isDemo ? "Original source detail · the figures above include local demo edits." : "These production totals are already included above."} Placed premium is reported by Agent Cloud; it is not a commission payment.</p>
                  <ul className="mt-2 space-y-1" aria-label="Vantage producer totals">
                    {vantageApi.producers.map(producer => (
                      <li key={producer.name} className="flex flex-wrap justify-between gap-x-3">
                        <span>{producer.name}</span>
                        <span>{producer.policies} policies · {fmt(producer.premium)} premium · {fmt(producer.placed)} placed</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
      {exceptionsQuery.isError && (
        <div className="mt-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
          Attribution exceptions did not load — production outside the agency totals can't be shown right now.
        </div>
      )}
      {exceptions.length > 0 && (
        <div className="mt-2 space-y-1 rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground" role="note">
          <p className="font-semibold text-foreground">Not counted in the agency totals</p>
          {exceptions.map((x) => (
            <p key={x.kind}>
              {fmt(Number(x.alp))} across {x.policies} {x.policies === 1 ? "policy" : "policies"}
              {x.kind === "no_agent_identity" ? " with no agent identity on your roster — needs an identity before it can count" : " from producers outside your roster (external agency placeholders)"}
              {x.largest_label ? ` · largest: ${x.largest_label} ${fmt(Number(x.largest_alp))}` : ""}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
