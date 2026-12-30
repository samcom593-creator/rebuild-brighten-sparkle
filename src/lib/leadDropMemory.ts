/**
 * What Lead Manager remembers about each agent (lead_drop_roster, 2026-12-08).
 *
 * Sam: "make me have to do less typing, make it easier to remember ... different agents and their states, and
 * their preferred states." Before this the drop form showed the licence file, which was empty or out of date for
 * most of the people leads go to, so every drop meant picking the same states again from a list of 50.
 *
 * The database answers once for the whole roster; this module reads that answer and holds the pure rules:
 *   - an agent's states (everything they take) and usual states (picked for you the moment you tap their name);
 *   - the last packs dropped to them by hand, each one something the form can send again exactly;
 *   - who was dropped to most recently, for the one-tap row.
 * Anything malformed is dropped, never guessed: a pack the form cannot show again is not offered.
 */
import { STATE_CODES } from "@/lib/leadStates";

export type PoolKey = "marketing" | "dialer" | "rewrite" | "winback";
const POOL_KEYS: ReadonlySet<string> = new Set(["marketing", "dialer", "rewrite", "winback"]);
const SORT_KEYS: ReadonlySet<string> = new Set(["tier", "chargeback", "departed", "premium", "oldest"]);

/** The tier chips each pool shows on the form. */
export const POOL_TIERS: Record<PoolKey, { v: string; label: string }[]> = {
  marketing: [{ v: "A", label: "A" }, { v: "B", label: "B" }, { v: "C", label: "C" }, { v: "D", label: "D" }],
  dialer: [{ v: "pos", label: "POS" }, { v: "A", label: "A" }, { v: "B", label: "B" }, { v: "F", label: "Fresh" }, { v: "C", label: "C" }, { v: "D", label: "D" }],
  rewrite: [{ v: "S", label: "S" }, { v: "A", label: "A" }, { v: "B", label: "B" }],
  winback: [{ v: "A", label: "Lapsed" }, { v: "B", label: "Other out-of-force" }],
};

/** The "Must have" chips each pool shows on the form. */
export const POOL_FLAGS: Record<PoolKey, { key: string; label: string }[]> = {
  marketing: [
    { key: "mortgage", label: "Mortgage" }, { key: "veteran", label: "Veteran" },
    { key: "homeowner", label: "Homeowner" }, { key: "policyholder", label: "Has a policy" },
  ],
  dialer: [],
  rewrite: [
    { key: "cc", label: "Card on file" }, { key: "no_bank", label: "No bank" },
    { key: "ssn_collected", label: "SSN collected" }, { key: "bank_collected", label: "Bank collected" },
    { key: "spouse", label: "Spouse opp" },
  ],
  winback: [],
};

/** Policyholders with a recorded chargeback, picked with the Chargebacks button (lead_pool_assign, marketing pool). */
export const CHARGEBACK_FLAG = "chargeback";

/** Whether the form has a control that shows this filter for this pool. */
function formShowsFlag(pool: PoolKey, flag: string, all: readonly string[]): boolean {
  if (POOL_FLAGS[pool].some((option) => option.key === flag)) return true;
  // The chargeback list is its own choice: never mixed with the POS queue.
  if (flag === CHARGEBACK_FLAG) return pool === "marketing" && !all.includes("pos_inventory");
  // The policy-info POS queue and the controls it opens (carrier, policy age, departed agents).
  if (pool !== "marketing" || !all.includes("pos_inventory")) return false;
  return flag === "pos_inventory" || flag === "pos_departed_producer" || flag.startsWith("pos_carrier:") || flag.startsWith("pos_age:");
}

/** The part of the form a remembered pack fills in. */
export type DropFilters = {
  tiers: string[];
  flags: string[];
  states: string[];
  campaigns: string[];
  minAge: string;
  maxAge: string;
  vantageOnly: boolean;
  sort: string;
};

export type DropRecipe = { pool: PoolKey; limit: number; at: string; filters: DropFilters };

export type AgentDropMemory = {
  user_id: string;
  /** The states they can write: licence file plus states of clients they wrote in the last year. It does not limit a drop. */
  licensed: string[];
  /** Every state this agent takes. */
  states: string[];
  /** The states selected for you when you pick this agent. */
  usual: string[];
  /** True when the owner saved the list; false while it is learned from past drops. */
  saved: boolean;
  unworked: number;
  live_leads: number;
  drops: number;
  last_drop_at: string | null;
  recipes: DropRecipe[];
};

/** Pack sizes offered as one-tap choices (the sizes actually dropped in the last month). */
export const PACK_SIZE_CHOICES = [100, 200, 300, 500, 1000] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stateList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (STATE_CODES.has(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

function textList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) return null;
  return [...new Set(value as string[])];
}

function wholeNumber(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? String(value) : null;
}

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** A remembered pack, or null when it holds anything the form could not send again exactly. */
export function parseRecipe(raw: unknown): DropRecipe | null {
  if (!isRecord(raw) || typeof raw.pool !== "string" || !POOL_KEYS.has(raw.pool)) return null;
  const limit = raw.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 5000) return null;
  if (typeof raw.at !== "string" || Number.isNaN(Date.parse(raw.at))) return null;
  const f = isRecord(raw.filters) ? raw.filters : {};
  const known = new Set(["sort", "tiers", "require_flags", "states", "campaigns", "min_age", "max_age", "vantage_only"]);
  if (Object.keys(f).some((key) => !known.has(key))) return null;
  const tiers = textList(f.tiers);
  const flags = textList(f.require_flags);
  const campaigns = textList(f.campaigns);
  const minAge = wholeNumber(f.min_age);
  const maxAge = wholeNumber(f.max_age);
  const sort = f.sort === undefined ? "tier" : f.sort;
  if (!tiers || !flags || !campaigns || minAge === null || maxAge === null) return null;
  if (typeof sort !== "string" || !SORT_KEYS.has(sort)) return null;
  const pool = raw.pool as PoolKey;
  if (tiers.some((tier) => !POOL_TIERS[pool].some((option) => option.v === tier))) return null;
  if (flags.some((flag) => !formShowsFlag(pool, flag, flags))) return null;
  if (sort === "departed" && !flags.includes("pos_inventory")) return null;
  if (sort === "premium" && !flags.includes("pos_inventory")) return null;
  if (f.vantage_only === true && pool !== "winback") return null;
  if (f.states !== undefined && (!Array.isArray(f.states) || stateList(f.states).length !== f.states.length)) return null;
  if (f.vantage_only !== undefined && typeof f.vantage_only !== "boolean") return null;
  return {
    pool, limit, at: raw.at,
    filters: { tiers, flags, states: stateList(f.states), campaigns, minAge, maxAge, vantageOnly: f.vantage_only === true, sort },
  };
}

/** The roster's memory, keyed by the agent's login. A row that cannot be read is left out. */
export function parseDropRoster(data: unknown): Map<string, AgentDropMemory> {
  const out = new Map<string, AgentDropMemory>();
  if (!Array.isArray(data)) return out;
  for (const raw of data) {
    if (!isRecord(raw) || typeof raw.user_id !== "string" || !raw.user_id) continue;
    const usual = stateList(raw.usual);
    const states = stateList(raw.states);
    for (const code of usual) if (!states.includes(code)) states.push(code);
    out.set(raw.user_id, {
      user_id: raw.user_id,
      licensed: stateList(raw.licensed),
      states,
      usual,
      saved: raw.saved === true,
      unworked: count(raw.unworked),
      live_leads: count(raw.live_leads),
      drops: count(raw.drops),
      last_drop_at: typeof raw.last_drop_at === "string" && !Number.isNaN(Date.parse(raw.last_drop_at)) ? raw.last_drop_at : null,
      recipes: (Array.isArray(raw.recipes) ? raw.recipes : []).map(parseRecipe).filter((r): r is DropRecipe => r !== null).slice(0, 3),
    });
  }
  return out;
}

/** The people dropped to most recently, newest first: the one-tap row above the full list. */
export function recentRecipients<T extends { user_id: string }>(agents: readonly T[], memory: ReadonlyMap<string, AgentDropMemory>, limit = 8): T[] {
  return agents
    .filter((agent) => memory.get(agent.user_id)?.last_drop_at)
    .sort((a, b) => (memory.get(b.user_id)!.last_drop_at!).localeCompare(memory.get(a.user_id)!.last_drop_at!))
    .slice(0, limit);
}

export function sameStates(a: Iterable<string>, b: Iterable<string>): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((code) => right.has(code));
}

const FLAG_WORDS: Record<string, string> = {
  ...Object.fromEntries(Object.values(POOL_FLAGS).flat().map((option) => [option.key, option.label])),
  pos_inventory: "POS", pos_departed_producer: "Departed agents", [CHARGEBACK_FLAG]: "Chargebacks",
};
/** A tier's chip label when it is a word ("Fresh", "Lapsed"), undefined when it is the plain letter. */
const tierWord = (pool: PoolKey, tier: string) => {
  const label = POOL_TIERS[pool].find((option) => option.v === tier)?.label;
  return label && label !== tier ? label : undefined;
};
const SORT_WORDS: Record<string, string> = { chargeback: "younger leads first", departed: "departed agents first", premium: "highest premium first", oldest: "oldest first" };

function flagWord(flag: string): string {
  if (flag.startsWith("pos_carrier:")) return flag.slice("pos_carrier:".length).replace(/_/g, " ");
  if (flag.startsWith("pos_age:")) {
    const age = flag.slice("pos_age:".length);
    return age === "under_9mo" ? "policy under 9 months" : age === "9mo_plus" ? "policy 9 months or older" : "policy date unavailable";
  }
  return FLAG_WORDS[flag] ?? flag.replace(/_/g, " ");
}

/**
 * One line that says what a pack is, in the words on the form: "Dialer · Tier A · KY, SC, IL". Used for the
 * remembered packs and for the line above the Drop button, so the two can be compared at a glance.
 */
export function describeDrop(pool: PoolKey, poolLabel: string, filters: DropFilters): string {
  const parts = [poolLabel];
  if (filters.tiers.length) {
    const words = filters.tiers.map((tier) => tierWord(pool, tier) ?? tier);
    const plain = filters.tiers.every((tier) => !tierWord(pool, tier));
    parts.push(plain ? `Tier ${words.join(", ")}` : words.join(", "));
  }
  for (const flag of filters.flags) parts.push(flagWord(flag));
  if (filters.vantageOnly) parts.push("Vantage only");
  if (filters.states.length) parts.push(filters.states.join(", "));
  if (filters.campaigns.length) parts.push(filters.campaigns.join(", "));
  if (filters.minAge && filters.maxAge) parts.push(`age ${filters.minAge} to ${filters.maxAge}`);
  else if (filters.minAge) parts.push(`age ${filters.minAge} and up`);
  else if (filters.maxAge) parts.push(`age ${filters.maxAge} and under`);
  if (SORT_WORDS[filters.sort]) parts.push(SORT_WORDS[filters.sort]);
  return parts.join(" · ");
}

/** 1,204 as "1.2K": the lead count under a state, small enough for a chip. */
export function shortCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 10_000) return `${(Math.floor(value / 100) / 10).toFixed(1).replace(/\.0$/, "")}K`;
  return `${Math.floor(value / 1000)}K`;
}
