import { supabase } from "@/integrations/supabase/client";
import type { ProductionSpotlight } from "./ProductionSpotlightSequence";

/**
 * Sam, 2026-12-07: on Mondays the sign-in spotlight is last week's leaderboard and the Top Producer of the Week.
 * It reads the same weekly/<Sunday>.json the weekly award plaques were printed from, so every number on the
 * board matches the plaque. The bucket's read policy already limits that file to active agents, admins and managers.
 */
type EditionCard = Record<string, unknown>;
type Edition = { day?: unknown; startDay?: unknown; period?: unknown; stage?: unknown; cards?: unknown };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const PLAQUE_AMOUNT = /^\$(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)(?!\d)/;

/** The Sunday that closed last week when `today` (a Phoenix business day) is a Monday; any other day, null. */
export function weekClosedBefore(today: string): string | null {
  if (!DAY.test(today)) return null;
  const date = new Date(today + "T12:00:00Z");
  if (Number.isNaN(date.getTime()) || date.getUTCDay() !== 1) return null;
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Turns a final weekly plaque edition into the spotlight. Anything that is not that exact, finished week is null. */
export function weeklySpotlightFromEdition(edition: Edition | null | undefined, sunday: string): ProductionSpotlight | null {
  if (!edition || edition.day !== sunday || edition.period !== "weekly" || edition.stage !== "final") return null;
  if (typeof edition.startDay !== "string" || !DAY.test(edition.startDay) || !Array.isArray(edition.cards)) return null;
  const cards = edition.cards as EditionCard[];
  const producers = cards.flatMap(card => {
    const { producerId: id, name, ap, deals } = card;
    if (card.kind !== "producer" || typeof id !== "string" || !UUID.test(id) || typeof name !== "string" || !name.trim()) return [];
    if (typeof ap !== "number" || !Number.isFinite(ap) || ap <= 0) return [];
    const count = typeof deals === "number" && Number.isInteger(deals) && deals >= 0 ? deals : 0;
    return [{ id, name: name.trim(), ap, deals: count, leader: card.leader === true }];
  });
  // The board crowns whoever the plaques crowned. No leader plaque, no weekly reveal: the daily board shows instead.
  const leader = producers.find(row => row.leader);
  if (!leader) return null;
  const ranked = [leader, ...producers.filter(row => row !== leader).sort((a, b) => b.ap - a.ap)]
    .map(({ id, name, ap, deals }) => ({ id, name, ap, deals }));
  const teamCard = cards.find(card => card.title === "Team production" && typeof card.summary === "string");
  const plaqueAmount = teamCard ? PLAQUE_AMOUNT.exec(teamCard.summary as string)?.[1] : undefined;
  const teamTotal = plaqueAmount ? Number(plaqueAmount.replaceAll(",", "")) : null;
  return {
    period: "weekly",
    start_day: edition.startDay,
    day: sunday,
    // undefined (not null) lets the portrait look up the agent's own photo, as the award wall does.
    producer: { ...ranked[0], photo_url: undefined },
    leaders: ranked,
    team_total: teamTotal !== null && Number.isFinite(teamTotal) ? teamTotal : null,
    team_deals: teamTotal !== null ? producers.reduce((sum, row) => sum + row.deals, 0) : null,
  };
}

/** Monday only: last week's final plaque edition as a spotlight, or null so the daily board shows. Never throws. */
export async function loadWeeklySpotlight(today: string): Promise<ProductionSpotlight | null> {
  const sunday = weekClosedBefore(today);
  if (!sunday) return null;
  try {
    const { data, error } = await supabase.storage.from("galaxy-award-posters").download(`weekly/${sunday}.json`);
    if (error || !data) return null;
    return weeklySpotlightFromEdition(JSON.parse(await data.text()) as Edition, sunday);
  } catch {
    return null;
  }
}
