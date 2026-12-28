/**
 * Rank bands for the agent dashboard.
 *
 * Sam, 2026-12-18: an agent must never read a number that says they are behind the
 * team. A rank is motivating only near the top, so the agent dashboard shows the
 * exact position for #1 to #3, "Top 10" for #4 to #10, and a neutral "On the board"
 * for anything lower. A rank with no production behind it (ap 0) is a tie at the
 * bottom and is never shown. Owner and admin surfaces keep the true rank.
 */
export type RankBand =
  | { kind: "rank"; rank: number }
  | { kind: "top10" }
  | { kind: "board" }
  | { kind: "none" };

export function rankBand(rank: number | null | undefined, production: number | null | undefined): RankBand {
  const r = Number(rank);
  const p = Number(production ?? 0);
  if (!Number.isFinite(r) || r < 1 || !Number.isFinite(p) || p <= 0) return { kind: "none" };
  if (r <= 3) return { kind: "rank", rank: Math.floor(r) };
  if (r <= 10) return { kind: "top10" };
  return { kind: "board" };
}

/** Cell copy for the Team standing grid. Never a number above #3. */
export function rankCellLabel(band: RankBand): string {
  switch (band.kind) {
    case "rank": return `#${band.rank}`;
    case "top10": return "Top 10";
    case "board": return "On the board";
    default: return "—";
  }
}

/** The crown chip over the production board. */
export function agencyChipLabel(band: RankBand, apMtd: number, fmtUsd: (n: number) => string): string {
  switch (band.kind) {
    case "rank": return `#${band.rank} in the agency this month`;
    case "top10": return "Top 10 in the agency this month";
    case "board": return `${fmtUsd(apMtd)} posted this month`;
    default: return "Your first deal this month puts you on the board";
  }
}

/** The Team rank tile: exact only for the top 3; otherwise a reach, never a number. */
export function teamTileValue(band: RankBand): string {
  return band.kind === "rank" ? `#${band.rank}` : "Top 3 within reach";
}

export function teamTileHint(band: RankBand): string {
  return band.kind === "rank" ? `Agency WTD #${band.rank}` : "Every deal moves you up";
}
