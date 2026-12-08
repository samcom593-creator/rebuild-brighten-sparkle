/**
 * The dashboard's money trend (2026-12-08): 30 days of what the agent made, the hourly rate this month and the
 * month-end pace, with a way into Finances. Shares the Finances query, so it costs one call for both pages.
 */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, TrendingDown, TrendingUp } from "lucide-react";
import { useMoneyBoard } from "@/hooks/useMoneyBoard";
import { cn } from "@/lib/utils";
import { amountOf, changePct, paceFor, pctText, perHour, periodFor, priorPeriod, seriesFor, totalsBetween, usd } from "@/lib/moneyBoard";
import "./money-board.css";

const W = 300; const H = 60;

export function MoneyMiniTrend({ hidden = false }: { hidden?: boolean }) {
  const board = useMoneyBoard();
  const data = board.data;
  const m = useMemo(() => {
    if (!data) return null;
    const period = periodFor("month", data.asOf, data.asOf);
    const prior = priorPeriod("month", period);
    const now = amountOf(totalsBetween(data.rows, period.start, period.end), "gross");
    const before = amountOf(totalsBetween(data.rows, prior.start, prior.end), "gross");
    const days = seriesFor(data.rows, "day", data.asOf, data.asOf).map((b) => b.totals.gross);
    const top = Math.max(1, ...days);
    const pts = days.map((v, i) => [(i / (days.length - 1)) * W, H - 4 - (v / top) * (H - 10)] as const);
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
    return { period, prior, now, before, line, area: `${line} L${W} ${H} L0 ${H} Z`, hourly: perHour(now, period.start, period.end), pace: paceFor(now, "month", period) };
  }, [data]);
  if (!data || !m) return null;
  const up = m.now >= m.before;
  return (
    <div className={cn("money-chart", up ? "money-chart--up" : "money-chart--down")}>
      {!hidden && (
        <svg className="money-mini__spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
          aria-label={`Your money by day, last 30 days. ${m.period.label} so far ${usd(m.now)}.`}>
          <path className="money-chart__area" d={m.area} />
          <path className="money-chart__line" d={m.line} />
        </svg>
      )}
      <div className="money-mini__foot">
        <span className={cn("money-chip", up ? "money-chip--up" : "money-chip--down")}>
          {up ? <TrendingUp className="size-4" aria-hidden /> : <TrendingDown className="size-4" aria-hidden />}
          {hidden ? "This month" : m.before > 0 ? `${pctText(changePct(m.now, m.before))} vs ${m.prior.label} to date` : "This month"}
        </span>
        {!hidden && <span className="money-chip">{usd(m.hourly)}/hr this month{m.pace !== null ? ` · pace ${usd(m.pace)}` : ""}</span>}
        <Link to="/dashboard/finances?tab=commissions" className="money-link">Open your money <ArrowUpRight className="size-4" aria-hidden /></Link>
      </div>
    </div>
  );
}
