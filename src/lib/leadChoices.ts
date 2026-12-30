import { callStage, type CallStage } from "@/lib/callStages";
import { leadCarrier } from "@/lib/leadCarrier";
import { leadTypeChips } from "@/lib/leadCardFacts";
import { matchesLeadQuery } from "@/lib/leadWorklist";
import { assignedPosSource, type MyLeadRow } from "@/lib/myLeads";

export const views = ["open", "due", "scheduled", "bad", "done", "held", "all"] as const;
export type LeadView = typeof views[number];
export const leadKinds = [
  ["pos", "Policyholders"], ["chargebacks", "Chargebacks"], ["type-veteran", "Veteran"],
  ["type-beneficiary", "Beneficiary lead"], ["type-fex", "Final expense"], ["type-mortgage", "Mortgage"],
] as const;

interface ChoiceRow extends MyLeadRow {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  quality_reason: string | null;
  state: string | null;
  bundle_id: string;
  bundle_name: string;
  attrs: Record<string, unknown> | null;
}

export type LeadFilters = {
  search: string; state: string; pack: string; carrier: string; kind: string;
  source: string; age: string; departed: boolean; view: LeadView; stage: CallStage | null;
};

function buckets() {
  const counts = new Map<string, number>();
  return {
    counts,
    add(key: string) { counts.set(key, (counts.get(key) ?? 0) + 1); },
    get(key = "") { return counts.get(key) ?? 0; },
  };
}

// Count what each choice will show, keeping the other filters in place.
// Changing category clears its dependent controls. Stage replaces work status.
export function leadChoices<T extends ChoiceRow>(
  rows: readonly T[], filters: LeadFilters, inView: (row: T, view: LeadView) => boolean,
) {
  const state = buckets(), pack = buckets(), carrier = buckets(), kind = buckets();
  const source = buckets(), age = buckets(), view = buckets(), stage = buckets(), displayedPacks = buckets();
  const matched: T[] = [];
  const states = new Set<string>(), sources = new Set<string>(), packs = new Map<string, string>();
  let departed = 0;
  for (const row of rows) {
    const policy = assignedPosSource(row), company = leadCarrier(row);
    if (policy) sources.add(policy);
    if (company && !carrier.counts.has(company)) carrier.counts.set(company, 0);
    if (row.state) states.add(row.state);
    packs.set(row.bundle_id, row.bundle_name);
    if (filters.search && !matchesLeadQuery(filters.search,
      [row.first_name, row.last_name, row.email, row.state, row.bundle_name, policy])) continue;
    const step = callStage(row);
    const shown = filters.stage ? filters.stage === step : inView(row, filters.view);
    const byState = !filters.state || filters.state === row.state;
    const byPack = !filters.pack || filters.pack === row.bundle_id;
    const byCarrier = !filters.carrier || filters.carrier === company;
    const kinds = leadTypeChips(row).map(chip => chip.key);
    if (policy) kinds.push("pos");
    if (row.attrs?.chargeback === true) kinds.push("chargebacks");
    const policyAge = String(row.attrs?.pos_policy_age ?? "unknown");
    const left = row.attrs?.pos_departed_producer === true;
    const bySource = !filters.source || filters.source === policy;
    const byAge = !filters.age || filters.age === policyAge;
    const byProducer = !filters.departed || left;
    const byKind = !filters.kind || (kinds.includes(filters.kind) &&
      (filters.kind !== "pos" || (bySource && byAge && byProducer)));
    if (byState && byPack && byCarrier && shown) {
      kind.add("");
      for (const key of kinds) kind.add(key);
      if (policy) {
        if (byAge && byProducer) { source.add(""); source.add(policy); }
        if (bySource && byProducer) { age.add(""); age.add(policyAge); }
        if (bySource && byAge && left) departed++;
      }
    }
    if (!byKind) continue;
    if (shown && byPack && byCarrier) { state.add(""); if (row.state) state.add(row.state); }
    if (shown && byState && byCarrier) { pack.add(""); pack.add(row.bundle_id); }
    if (shown && byState && byPack) { carrier.add(""); if (company) carrier.add(company); }
    if (!byState || !byPack || !byCarrier) continue;
    for (const key of views) if (inView(row, key)) view.add(key);
    stage.add(step);
    if (shown) {
      matched.push(row);
      displayedPacks.add(row.bundle_id);
    }
  }
  return { matched, state, pack, carrier, kind, source, age, departed, view, stage, displayedPacks,
    states: [...states].sort(), sources: [...sources].sort(), packs: [...packs] };
}
