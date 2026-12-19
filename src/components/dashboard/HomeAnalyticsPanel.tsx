import { Flame, Shield, TrendingUp } from "lucide-react";
import { GoldTrendChart, type GoldTrendPoint } from "@/components/charts/GoldTrendChart";
import { rollingAverage } from "@/lib/rollingAverage";
import { CountUp } from "@/components/ui/delight/CountUp";
import { APEX_BRAND } from "@/config/brand";
import { cn } from "@/lib/utils";
import { money, monthShort, type HomeData } from "@/lib/homeDashboard";

// F24 (2026-10-14 Galaxy OS map): AgentCloudHome imports this file with React.lazy from inside the
// "Trend and policy status" disclosure, so nothing here loads until a viewer opens it.
// 2026-12-08 (Sam: "the analytics looked kind of cheap... I like graphs way more"): the Recharts area chart and
// the grey status tiles are now the Finances money board's look. The chart is plain SVG (GoldTrendChart), so this
// panel no longer pulls the charts vendor chunk either.

// Order and copy follow the AC reference exactly. status_not_reported is APEX's
// own honest bucket: AgentLink returns policyStatus=None for 1,304 of 1,731
// deals upstream, and folding that into "Carrier N/A" would dress a data gap as
// a carrier problem.
type Tone = "green" | "cyan" | "gold" | "red" | "plain";
const STATUS_TILES: Array<{ key: string; label: string; tone: Tone }> = [
  { key: "active", label: "Active", tone: "green" },
  { key: "issued_not_paid", label: "Issued, Not Paid", tone: "green" },
  { key: "in_review", label: "In Review", tone: "cyan" },
  { key: "lapse_pending", label: "Lapse Pending", tone: "gold" },
  { key: "lapsed", label: "Lapsed", tone: "red" },
  { key: "cancelled", label: "Cancelled", tone: "red" },
  { key: "withdrawn", label: "Withdrawn", tone: "plain" },
  { key: "not_taken", label: "Not Taken", tone: "gold" },
  { key: "postponed", label: "Postponed", tone: "plain" },
  { key: "status_not_reported", label: "Status not reported", tone: "plain" },
];
const SEGMENT: Record<Tone, string> = {
  green: "hsl(152 78% 48%)", cyan: "hsl(190 92% 56%)", gold: "hsl(45 96% 58%)", red: "hsl(352 92% 63%)", plain: "hsl(240 6% 40%)",
};

export interface HomeAnalyticsPanelProps {
  trend: HomeData["trend"];
  lifetime: HomeData["lifetime"];
  policyStatus: HomeData["policy_status"];
  /** Phoenix business day "YYYY-MM-DD"; when the last trend month is this month, it is compared on pace. */
  todayKey?: string;
}

export function HomeAnalyticsPanel({ trend, lifetime, policyStatus, todayKey }: HomeAnalyticsPanelProps) {
  const rows = trend ?? [];
  const avg = rollingAverage(rows.map((t) => t.ap), 3);
  const points: GoldTrendPoint[] = rows.map((t, i) => ({
    key: t.m, label: monthShort(t.m), short: monthShort(t.m).split(" ")[0], bar: t.ap, line: avg[i],
    note: `${t.policies.toLocaleString()} ${t.policies === 1 ? "policy" : "policies"}`,
  }));
  const latest = rows[rows.length - 1];
  const prior = rows[rows.length - 2];
  // A month still running is compared on its month-end pace, never its partial total: day 8 of December against
  // all of November reads as a fall every month until the last week.
  const running = Boolean(latest && todayKey && todayKey.slice(0, 7) === latest.m);
  const pace = latest && running && todayKey
    ? (() => {
        const [y, m, d] = todayKey.split("-").map(Number);
        const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return (latest.ap / Math.max(d, 1)) * days;
      })()
    : latest?.ap ?? 0;
  const up = !latest || !prior || pace >= prior.ap;
  const delta = latest && prior && prior.ap > 0 ? ((pace - prior.ap) / prior.ap) * 100 : null;
  const total = rows.reduce((sum, t) => sum + t.ap, 0);
  const best = rows.reduce<(typeof rows)[number] | null>((top, t) => (!top || t.ap > top.ap ? t : top), null);
  const statusTotal = STATUS_TILES.reduce((sum, t) => sum + (policyStatus?.[t.key] ?? 0), 0);

  return (
    <div className="space-y-5">
      {/* PRODUCTION TREND */}
      <section className={cn("money-board", !up && "money-board--down")} aria-label="Production trend, 12 months">
        <div className="money-board__top">
          <p className="money-board__eyebrow"><Flame className="size-4" aria-hidden />Production trend · 12 months</p>
          <span className="money-chip money-chip--gold">{money(total)} in 12 months</span>
        </div>
        <div className="money-board__hero">
          <p className="money-board__label">{latest ? `${monthShort(latest.m)} so far` : "This month"}</p>
          <p className="money-board__number">
            <span className="money-board__figure"><CountUp value={latest?.ap ?? 0} format={money} /></span>
            {delta !== null && (
              <span className={cn("money-chip money-board__delta", delta > 0 ? "money-chip--up" : "money-chip--gold")}>
                {delta > 0 && <TrendingUp className="size-4" aria-hidden />}
                {running ? `On pace for ${money(pace)} · ` : ""}
                {delta === 0 ? "Level with " : Math.abs(delta) < 0.1 ? (delta < 0 ? "Under 0.1% below " : "Under 0.1% above ") :
                  Math.abs(delta).toFixed(1) + (delta < 0 ? "% below " : "% above ")}
                {prior ? monthShort(prior.m) : "last month"}
              </span>
            )}
          </p>
          <p className="money-board__sub">
            Best month <b className="is-gold">{best ? `${monthShort(best.m)} · ${money(best.ap)}` : "—"}</b> · Book <b>{money(lifetime.ap)}</b> across <b>{lifetime.policies.toLocaleString()}</b> policies
          </p>
        </div>
        {points.length > 0
          ? <GoldTrendChart points={points} format={money} barLabel="Posted ALP" lineLabel="3-month average" up={up} ariaLabel="Posted ALP by month, last 12 months" />
          : <p className="money-panel__empty">No production in the last 12 months yet.</p>}
        <p className="money-board__foot">
          <span className="money-board__brand">{APEX_BRAND.legalName}</span>
          <span>Posted annual premium. Not a carrier statement.</span>
        </p>
      </section>

      {/* POLICY STATUS */}
      <section className="money-panel" aria-label="Policy status">
        <div className="money-panel__head">
          <h3 className="money-panel__title"><Shield className="size-4 is-green" aria-hidden />Policy status</h3>
          <span className="money-panel__total money-panel__total--gold">{lifetime.policies.toLocaleString()} policies · {money(lifetime.ap)}</span>
        </div>
        {statusTotal > 0 && (
          <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-white/5" role="img"
            aria-label={STATUS_TILES.filter((t) => (policyStatus?.[t.key] ?? 0) > 0).map((t) => `${t.label} ${policyStatus[t.key]}`).join(", ")}>
            {STATUS_TILES.map((t) => {
              const n = policyStatus?.[t.key] ?? 0;
              return n > 0 ? <span key={t.key} style={{ width: `${(n / statusTotal) * 100}%`, background: SEGMENT[t.tone] }} /> : null;
            })}
          </div>
        )}
        <div className="money-split">
          {STATUS_TILES.map((t) => {
            const n = policyStatus?.[t.key] ?? 0;
            return (
              <div key={t.key} className={cn("money-tile", t.tone !== "plain" && `money-tile--${t.tone}`)}>
                <p className="money-tile__label">{t.label}</p>
                <p className="money-tile__value">{n.toLocaleString()}</p>
                <p className="money-tile__hint">{statusTotal > 0 ? `${Math.round((n / statusTotal) * 100)}% of the book` : "—"}</p>
              </div>
            );
          })}
        </div>
        {(policyStatus?.status_not_reported ?? 0) > 0 && (
          <p className="money-alert">
            The legacy book does not report a policy status for {(policyStatus.status_not_reported).toLocaleString()} of these historical policies, so lapse and chargeback tracking is blind on them.
          </p>
        )}
      </section>
    </div>
  );
}
