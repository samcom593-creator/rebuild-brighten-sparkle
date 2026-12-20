import { useEffect, useState, type CSSProperties } from "react";
import { CelebrationPortrait } from "./CelebrationPortrait";
import { CountUp } from "@/components/ui/delight/CountUp";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import "./daily-production-spotlight.css";

export type RankedProducer = { id: string; name: string; ap: number; deals: number };
export type ProductionSpotlight = {
  day: string;
  /** "weekly" on Mondays: last week's board, from the weekly plaques. `day` is then the Sunday that closed the week. */
  period?: "daily" | "weekly";
  start_day?: string | null;
  producer: RankedProducer & { photo_url?: string | null };
  leaders?: RankedProducer[];
  /** The team number every shared board shows for this day. It comes from the server and is never summed here. */
  team_total?: number | null;
  team_deals?: number | null;
};

/** Sam, 2026-12-08: the full team board plays first for ten seconds, then the top producer reveal. */
export const SPOTLIGHT_BOARD_MS = 10_000;
/** Sam, 2026-12-09: nobody skips the top producer. The window cannot be closed until the reveal has been on screen this long. */
export const SPOTLIGHT_REVEAL_HOLD_MS = 2_500;

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const formatMoney = (n: number) => money.format(n);
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const weekLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function ProductionSpotlightSequence({ result, onClose }: { result: ProductionSpotlight; onClose: () => void }) {
  const winner = result.producer;
  const runners = result.leaders?.filter(row => row.id !== winner.id) ?? [];
  const hasBoard = Boolean(result.leaders?.length);
  const [showWinner, setShowWinner] = useState(false);
  // Coming back to the board from the reveal means the viewer wants to read it: no second auto-advance.
  const [held, setHeld] = useState(false);
  const onBoard = hasBoard && !showWinner;
  const weekly = result.period === "weekly" && Boolean(result.start_day);
  const date = weekly ? "Week of " + weekLabel.formatRange(new Date(result.start_day!), new Date(result.day)) : dayLabel.format(new Date(result.day));
  const topLabel = weekly ? "Top Producer of the Week" : "Top Producer";
  const everyone = [winner, ...runners];
  const total = typeof result.team_total === "number" && Number.isFinite(result.team_total) ? result.team_total : null;
  const deals = typeof result.team_deals === "number" && Number.isFinite(result.team_deals)
    ? result.team_deals : everyone.reduce((sum, row) => sum + row.deals, 0);
  const [canClose, setCanClose] = useState(false);
  const top = winner.ap > 0 ? winner.ap : 1;

  useEffect(() => {
    if (!onBoard || held) return;
    const timer = window.setTimeout(() => setShowWinner(true), SPOTLIGHT_BOARD_MS);
    return () => window.clearTimeout(timer);
  }, [onBoard, held]);

  useEffect(() => {
    if (onBoard || canClose) return;
    const timer = window.setTimeout(() => setCanClose(true), SPOTLIGHT_REVEAL_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [onBoard, canClose]);

  return <Dialog open onOpenChange={open => { if (!open && canClose) onClose(); }}>
    <DialogContent
      className={weekly ? "daily-spotlight daily-spotlight--weekly p-0" : "daily-spotlight p-0"}
      data-locked={canClose ? undefined : "true"}
      onInteractOutside={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (!canClose) event.preventDefault(); }}
    >
      {onBoard ? <div className="daily-spotlight-board">
        <img className="daily-spotlight-brand" src="/img/galaxy-financial-logo.webp" alt="Galaxy Financial" />
        <DialogTitle>{weekly ? "Last week's leaderboard" : "Production leaderboard"}</DialogTitle>
        <DialogDescription>{date} · Posted annual premium</DialogDescription>
        {total !== null && <div className="daily-spotlight-total" aria-label={`Team production ${formatMoney(total)}, ${deals} deals from ${everyone.length} producers`}>
          <em className="daily-spotlight-total-label">Team production</em>
          <strong className="daily-spotlight-total-amount"><CountUp value={total} format={formatMoney} /></strong>
          <small className="daily-spotlight-total-meta">{deals} {deals === 1 ? "deal" : "deals"} · {everyone.length} {everyone.length === 1 ? "producer" : "producers"}</small>
        </div>}
        <ol className="daily-spotlight-ranks" aria-label="Ranked producers">
          {everyone.map((person, index) => {
            const style = { "--row": index, "--share": Math.max(0.04, Math.min(1, person.ap / top)) } as CSSProperties;
            return <li key={person.id} value={index + 1} className={index === 0 ? "daily-spotlight-rank-first" : "daily-spotlight-runner"} style={style}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              {index === 0
                ? <div className="daily-spotlight-board-winner">
                    <CelebrationPortrait id={winner.id} name={winner.name} photo={winner.photo_url} />
                    <div><small>{topLabel}</small><b>{winner.name}</b></div>
                  </div>
                : <b>{person.name}</b>}
              <strong>{money.format(person.ap)}</strong>
              <i className="daily-spotlight-bar" aria-hidden="true" />
            </li>;
          })}
        </ol>
        <div className="daily-spotlight-board-footer">
          <button type="button" onClick={() => setShowWinner(true)}>Show top producer</button>
          {canClose && <button type="button" className="daily-spotlight-continue" onClick={onClose}>Continue</button>}
          {!held && <span className="daily-spotlight-countdown" aria-hidden="true" />}
        </div>
      </div> : <div className="daily-spotlight-reveal">
        <div className="daily-spotlight-rays" aria-hidden="true" />
        <div className="daily-spotlight-portrait" aria-hidden="true">
          <CelebrationPortrait id={winner.id} name={winner.name} photo={winner.photo_url} />
        </div>
        <div className="daily-spotlight-copy">
          <img className="daily-spotlight-brand" src="/img/galaxy-financial-logo.webp" alt="Galaxy Financial" />
          {weekly && <div className="daily-spotlight-crown" aria-hidden="true">👑</div>}
          <DialogTitle aria-live="polite">{topLabel}</DialogTitle>
          <p className="daily-spotlight-name">{winner.name}</p>
          <p className="daily-spotlight-ap">{money.format(winner.ap)}</p>
          <DialogDescription>{winner.deals} posted {winner.deals === 1 ? "deal" : "deals"} · {date} · Annual premium</DialogDescription>
          {/* Sam, 2026-12-09: "I can't get past production leaderboard". The only way out was a small X, and the two
              visible buttons led to each other. The way out is now the main button, there once the reveal has been seen. */}
          <button type="button" className="daily-spotlight-continue" disabled={!canClose} onClick={onClose}>Continue</button>
          {hasBoard && <button type="button" onClick={() => { setHeld(true); setShowWinner(false); }}>View leaderboard</button>}
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
