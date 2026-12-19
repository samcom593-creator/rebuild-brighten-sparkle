import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronsRight, Minus } from "lucide-react";
import { plural } from "@/lib/leaderboardBoard";

/**
 * Rank change beside a name. Sam 2026-12-18: agent-visible boards show a climb or a steady rank, never a drop, so a
 * fall renders nothing unless the board is a leaders-only one that passes showDown.
 */
export function RankMovement({ rank, priorRank, since = "from the prior period", showDown = false }: {
  rank: number;
  priorRank: number | null | undefined;
  since?: string;
  showDown?: boolean;
}) {
  if (priorRank === undefined) return null;
  if (priorRank === null) return <span className="growth-board-move" title="First appearance compared with the prior period">New</span>;
  const change = priorRank - rank;
  if (change < 0 && !showDown) return null;
  const direction = change > 0 ? "up" : change < 0 ? "down" : "same";
  const Icon = change > 0 ? ArrowUp : change < 0 ? ArrowDown : Minus;
  const label = change === 0 ? "Rank unchanged" : `${change > 0 ? "Up" : "Down"} ${plural(Math.abs(change), "place")} ${since}`;
  return (
    <span key={change} className="growth-board-move" data-direction={direction} aria-label={label} title={label}>
      <Icon size={16} strokeWidth={2.8} aria-hidden />{change !== 0 && <span aria-hidden>{Math.abs(change)}</span>}
    </span>
  );
}

/** Each agent's row is keyed within one reporting window. Only compare ranks seen in that window. */
export function LiveRankMovement({ rank }: { rank: number }) {
  const [observed, setObserved] = useState({ rank, previous: undefined as number | undefined });
  if (rank !== observed.rank) setObserved({ rank, previous: observed.rank });
  return <RankMovement rank={rank} priorRank={observed.previous} since="since the last rank change on this screen" />;
}

export function ProductionTrack({ premium, leader }: { premium: number; leader: number }) {
  if (leader <= 0) return null;
  const percentage = Math.max(0, Math.min(100, premium / leader * 100));
  return (
    <div className="standing-track" aria-hidden>
      <span style={{ width: `${percentage}%` }}>
        {percentage > 0 && <ChevronsRight className="standing-track-tip" size={15} strokeWidth={3} />}
      </span>
    </div>
  );
}
