import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { shiftDateKey } from "@/lib/businessClock";
import { completeRows } from "@/lib/dashboardRecords";

/**
 * Agency production for the owner's Command Center.
 *
 * These panels used to read agentlink_deals_snapshot. That import stopped in the fall of 2026, so they drew empty
 * charts and "Every producer cleared $5K this week" while real sales kept posting. v_production_unified is the view
 * the headline on the same page reads. Dates are business-day keys ("YYYY-MM-DD") and both ends are included.
 */
export type AgencyDeal = Pick<Tables<"v_production_unified">,
  "row_key" | "agent_id" | "agent_name" | "annual_premium" | "carrier" | "product" | "posted_date">;

export const LOW_PRODUCER_TARGET = 5000;

/** Carrier sales with no agent on record are booked under this placeholder. It counts for the agency, never as a person. */
export const UNATTRIBUTED_AGENT_ID = "00000000-0000-0000-0000-00000000a008";

export async function loadAgencyDeals(fromKey: string, toKey: string, signal?: AbortSignal): Promise<AgencyDeal[]> {
  return completeRows((from, to) => {
    const query = supabase.from("v_production_unified")
      .select("row_key,agent_id,agent_name,annual_premium,carrier,product,posted_date")
      .gte("posted_date", fromKey).lte("posted_date", toKey)
      .order("posted_date", { ascending: false }).order("row_key", { ascending: true }).range(from, to);
    return signal ? query.abortSignal(signal) : query;
  }, row => row.row_key);
}

const premium = (deal: AgencyDeal) => Number(deal.annual_premium ?? 0);

export function sumPremium(deals: readonly AgencyDeal[]): number {
  return deals.reduce((sum, deal) => sum + premium(deal), 0);
}

/**
 * The policy type behind what was typed on the sale. Agents enter free text and carriers send plan codes
 * (tawln and gawln are TruStage whole life plans, banwlsi and banwlgi are Banner's). "Life" or a rate class such as
 * "Under 75 - Standard" does not say which type it is, so it is reported that way rather than guessed.
 */
export function productType(product: string | null | undefined): string {
  const text = product?.trim().toLowerCase() ?? "";
  if (/whole|^(tawl|gawl|banwl)/.test(text)) return "Whole life";
  if (/final expense/.test(text)) return "Final expense";
  if (/\bterm\b/.test(text)) return "Term";
  if (/\biul\b|universal/.test(text)) return "Universal life";
  return "Type not entered";
}

/** Deals and premium per carrier or policy type, largest premium first. */
export function mixBy(deals: readonly AgencyDeal[], field: "carrier" | "product") {
  const totals = new Map<string, { name: string; ap: number; deals: number }>();
  for (const deal of deals) {
    const name = field === "product" ? productType(deal.product) : deal.carrier?.trim() || "Not recorded";
    const row = totals.get(name) ?? { name, ap: 0, deals: 0 };
    row.ap += premium(deal);
    row.deals += 1;
    totals.set(name, row);
  }
  return Array.from(totals.values()).sort((a, b) => b.ap - a.ap || a.name.localeCompare(b.name));
}

/** One row per day from fromKey to toKey, zero days included, at most `cap` days. */
export function dailyTotals(deals: readonly AgencyDeal[], fromKey: string, toKey: string, cap = 90) {
  const days = new Map<string, { deals: number; ap: number }>();
  for (let key = fromKey; key <= toKey && days.size < cap; key = shiftDateKey(key, 1)) days.set(key, { deals: 0, ap: 0 });
  for (const deal of deals) {
    const day = deal.posted_date ? days.get(deal.posted_date.slice(0, 10)) : undefined;
    if (!day) continue;
    day.deals += 1;
    day.ap += premium(deal);
  }
  return Array.from(days, ([day, total]) => ({ day, ...total }));
}

/** The 7 days ending today against the 7 days before them. */
export function weekOverWeek(deals: readonly AgencyDeal[], today: string) {
  const days = dailyTotals(deals, shiftDateKey(today, -13), today);
  const chart = days.slice(7).map((day, i) => {
    const weekday = new Date(`${day.day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    return { idx: i, weekday, lastWeek: days[i].ap, thisWeek: day.ap, dayLabel: weekday };
  });
  const thisWeekTotal = chart.reduce((sum, day) => sum + day.thisWeek, 0);
  const lastWeekTotal = chart.reduce((sum, day) => sum + day.lastWeek, 0);
  const deltaPct = lastWeekTotal > 0 ? ((thisWeekTotal - lastWeekTotal) / lastWeekTotal) * 100 : 0;
  return { chart, thisWeekTotal, lastWeekTotal, deltaPct };
}

/** Second agent records that belong to the same person: record id to main record id. */
export async function loadMergedAgents(deals: readonly AgencyDeal[]): Promise<Map<string, string>> {
  const ids = Array.from(new Set(deals.map(deal => deal.agent_id).filter((id): id is string => Boolean(id))));
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase.from("agents").select("id,canonical_agent_id").in("id", ids).not("canonical_agent_id", "is", null);
  if (error) throw error;
  return new Map((data ?? []).map(row => [row.id, row.canonical_agent_id as string]));
}

/**
 * Agents who sold something but stayed under the target, lowest first. `producers` counts everyone who sold.
 * `merged` adds a person's second record to their main one, so one person is never listed, or judged, twice.
 */
export function lowProducers(deals: readonly AgencyDeal[], merged: ReadonlyMap<string, string> = new Map(), target = LOW_PRODUCER_TARGET) {
  const byAgent = new Map<string, { agentId: string; name: string; deals: number; ap: number }>();
  for (const deal of deals) {
    if (!deal.agent_id || deal.agent_id === UNATTRIBUTED_AGENT_ID) continue;
    const agentId = merged.get(deal.agent_id) ?? deal.agent_id;
    const row = byAgent.get(agentId) ?? { agentId, name: deal.agent_name ?? "Name not recorded", deals: 0, ap: 0 };
    row.deals += 1;
    row.ap += premium(deal);
    byAgent.set(agentId, row);
  }
  const sellers = Array.from(byAgent.values()).filter(row => row.ap > 0);
  return { list: sellers.filter(row => row.ap < target).sort((a, b) => a.ap - b.ap), producers: sellers.length };
}

/** The stretch of equal length that ends the day before fromKey. */
export function priorRange(fromKey: string, toKey: string) {
  let length = 1;
  for (let key = fromKey; key < toKey; key = shiftDateKey(key, 1)) length += 1;
  return { from: shiftDateKey(fromKey, -length), to: shiftDateKey(fromKey, -1) };
}

/** The Monday of the week a date key falls in. */
export function mondayOf(key: string): string {
  return shiftDateKey(key, -((new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7));
}
