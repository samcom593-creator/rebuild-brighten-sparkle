/**
 * Agent player card (Sam, 2026-12-08): the profile opens full screen with a FIFA-style card on top.
 *
 * Source: agent_player_card(p_agent) (definer; admin, the agent, or their upline). Six real stats rated 40..99
 * against the agency's active sellers, with the raw value behind each. The wording here is what the card prints.
 */
import { STATE_LABEL, type ContractState } from "@/lib/ethosContractCheck";

export const STAT_KEYS = ["PRD", "DLS", "PER", "ACT", "REC", "CTR"] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type StatUnit = "usd90" | "count90" | "pct" | "days30" | "count" | "state";
export type Position = "OWN" | "MGR" | "PRO" | "RKE";
export type Tier = "icon" | "elite" | "rare" | "base";

export const POSITION_LABEL: Record<Position, string> = {
  OWN: "Owner", MGR: "Manager", PRO: "Producer", RKE: "Rookie",
};

export interface PlayerStat { key: StatKey; label: string; rating: number | null; value: number | string | null; unit: StatUnit }
export interface PlayerCardData {
  agentId: string; overall: number; position: Position; stats: PlayerStat[];
  apRank: number | null; peerCount: number | null;
}

const BAD = "The player card returned an unexpected result.";
const UNITS: readonly StatUnit[] = ["usd90", "count90", "pct", "days30", "count", "state"];

function rating(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(99, Math.round(n))) : null;
}

export function parsePlayerCard(raw: unknown): PlayerCardData {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(BAD);
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.stats)) throw new Error(BAD);
  const stats = r.stats.map((item): PlayerStat => {
    const s = (item ?? {}) as Record<string, unknown>;
    const key = String(s.key) as StatKey;
    const unit = String(s.unit) as StatUnit;
    if (!STAT_KEYS.includes(key) || !UNITS.includes(unit)) throw new Error(BAD);
    const value = s.value === null || s.value === undefined ? null : unit === "state" ? String(s.value) : Number(s.value);
    return { key, label: String(s.label ?? key), rating: rating(s.rating), value, unit };
  });
  const position = String(r.position) as Position;
  return {
    agentId: String(r.agentId ?? ""),
    overall: rating(r.overall) ?? 40,
    position: position in POSITION_LABEL ? position : "PRO",
    stats,
    apRank: r.apRank == null ? null : Number(r.apRank),
    peerCount: r.peerCount == null ? null : Number(r.peerCount),
  };
}

export function tierFor(overall: number): Tier {
  if (overall >= 90) return "icon";
  if (overall >= 80) return "elite";
  if (overall >= 70) return "rare";
  return "base";
}

export const TIER_LABEL: Record<Tier, string> = { icon: "Icon", elite: "Elite", rare: "Rare", base: "Base" };

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The raw value behind a rating, in words: "$11,497 posted in 90 days". */
export function statValueLine(stat: PlayerStat): string {
  const v = stat.value;
  if (v === null || v === "") {
    return stat.unit === "pct" ? "Not enough history yet" : stat.unit === "state" ? "Has not sold yet" : "None yet";
  }
  switch (stat.unit) {
    case "usd90": return `${usd(Number(v))} posted in 90 days`;
    case "count90": return `${plural(Number(v), "deal")} in 90 days`;
    case "pct": return `${Number(v)}% of deals still in force`;
    case "days30": return `${plural(Number(v), "selling day")} in the last 30`;
    case "count": return `${plural(Number(v), "active recruit")}`;
    case "state": return String(v) === "owner" ? "Top of the hierarchy" : STATE_LABEL[String(v) as ContractState] ?? String(v);
  }
}

/** Green when it is strong, red-orange when it needs work (Galaxy: green money/wins, red-orange losses). */
export function statTone(r: number | null): "strong" | "weak" | "none" {
  if (r === null) return "none";
  return r >= 70 ? "strong" : "weak";
}

export function rankLine(card: PlayerCardData): string | null {
  if (!card.apRank || !card.peerCount) return null;
  return `#${card.apRank} of ${card.peerCount} in production, last 90 days`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "G";
}
