import { useState, type ReactNode } from "react";
import { Flame } from "lucide-react";
import { GoldTrendChart, type GoldTrendPoint } from "@/components/charts/GoldTrendChart";
import { CountUp } from "@/components/ui/delight/CountUp";
import { shortMoney, teamChartPoints, teamChartWindow, type DayRow } from "@/lib/teamDailyChart";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { supabase } from "@/integrations/supabase/client";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
type Period = { start: string; end: string };
type Props = Period & { privateView?: boolean; onToggle?: () => void; onBreakdown?: () => void; board?: boolean; aside?: ReactNode };
export function TeamRecognitionTotal({ start, end, privateView = false, onToggle, onBreakdown, board = false, aside }: Props) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["team-recognition-total", user?.id, start, end, privateView],
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    gcTime: privateView ? 0 : 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("galaxy_recognition_total", { p_start: start, p_end: end, p_true: privateView });
      if (error) throw error;
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          typeof data.amount !== "number" || !Number.isFinite(data.amount) ||
          typeof data.deals !== "number" || !Number.isSafeInteger(data.deals) || data.deals < 0) {
        throw new Error("Team total unavailable");
      }
      return { amount: data.amount, deals: data.deals };
    },
  });
  const chartWindow = teamChartWindow(start, end);
  const daily = useQuery({
    queryKey: ["team-daily", user?.id, chartWindow.start, chartWindow.end],
    enabled: Boolean(board && user?.id),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("galaxy_team_daily" as never, { p_start: chartWindow.start, p_end: chartWindow.end } as never);
      if (error) throw error;
      return (Array.isArray(data) ? data : []) as DayRow[];
    },
  });
  useProductionRealtime(() => { if (user) { void query.refetch(); if (board) void daily.refetch(); } });
  const points = daily.data ? teamChartPoints(daily.data, chartWindow) : [];
  const title = "Team production";
  if (board) {
    const best = points.reduce<GoldTrendPoint | null>((top, p) => (!top || p.bar > top.bar ? p : top), null);
    // Falling only when the last full week (or 4 weeks, on weekly bars) trails the one before it; a short
    // window has no fair comparison, so a weekend dip never paints the line red.
    const span = points.length > 62 ? 4 : 7;
    const sum = (list: GoldTrendPoint[]) => list.reduce((total, p) => total + p.bar, 0);
    const recent = points.length >= span * 2 ? sum(points.slice(-span)) : 1;
    const earlier = points.length >= span * 2 ? sum(points.slice(-span * 2, -span)) : 0;
    return (
      <section aria-label={title} className="money-board">
        <div className="money-board__top">
          <p className="money-board__eyebrow"><Flame className="size-4" aria-hidden />Galaxy team</p>
          {best && best.bar > 0 && <span className="money-chip money-chip--gold">Best {best.label} · {shortMoney(best.bar)}</span>}
        </div>
        <div className="money-board__hero">
          <h2 className="money-board__label">{title}</h2>
          <p className="money-board__number">
            {query.data
              ? <span className="money-board__figure"><CountUp value={query.data.amount} format={(n) => dollars.format(n)} /></span>
              : query.isError ? <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry team total</Button>
              : <span role="status" className="text-base">Loading total…</span>}
          </p>
        </div>
        {daily.isError
          ? <p className="money-panel__empty">The daily chart could not load. <button type="button" className="font-bold underline" onClick={() => void daily.refetch()}>Retry</button></p>
          : points.length > 1 && <GoldTrendChart points={points} format={shortMoney} barLabel="Team premium" lineLabel={points.length > 62 ? "4-week average" : "7-day average"}
              up={recent >= earlier} ariaLabel="Team posted premium by day" />}
        {aside}
        {onToggle && <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" aria-pressed={privateView} onClick={onToggle}>{privateView ? "Hide breakdown" : "Show breakdown"}</Button>
          {privateView && onBreakdown && <Button type="button" size="sm" variant="outline" onClick={onBreakdown}>Producer breakdown</Button>}
        </div>}
      </section>
    );
  }
  return (
    <section aria-label={title} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
        {query.data ? <>
          <strong className="text-2xl font-bold tabular-nums text-foreground">{dollars.format(query.data.amount)}</strong>
        </> : query.isError ? <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry team total</Button>
          : <span role="status" className="text-sm">Loading total…</span>}
      </div>
      {onToggle && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" aria-pressed={privateView} onClick={onToggle}>{privateView ? "Hide breakdown" : "Show breakdown"}</Button>
        {privateView && onBreakdown && <Button type="button" size="sm" variant="outline" onClick={onBreakdown}>Producer breakdown</Button>}
      </div>}
    </section>
  );
}

/** `board` draws the team graph (owner Home: "the production graph still looks ass" was a bare number in a box). */
export function HomeTeamRecognition({ start, end, presenting, onBreakdown, children, board = false, aside }: Period & { presenting: boolean; onBreakdown: () => void; children?: ReactNode; board?: boolean; aside?: ReactNode }) {
  const owner = useSamPrivateAccess();
  const [revealed, setRevealed] = useState(false);
  const mayReveal = owner.allowed && !presenting;
  return <><TeamRecognitionTotal start={start} end={end} board={board} aside={aside} privateView={mayReveal && revealed}
    onToggle={mayReveal ? () => setRevealed(value => !value) : undefined} onBreakdown={onBreakdown} />
    {mayReveal && revealed && children}</>;
}
