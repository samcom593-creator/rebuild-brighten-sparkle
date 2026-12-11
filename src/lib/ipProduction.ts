/**
 * IP production: of the deals an agent posted, the ones a carrier's own record
 * lists as issued and in force. Posted deals keep counting on every board; this
 * is the number shown beside them on the profile.
 */
export const IP_GROUPS = ["ip", "pending", "at_risk", "fell_off", "none", "unreadable", "unclear", "waiting"] as const;
export type IpGroupKey = (typeof IP_GROUPS)[number];

export interface IpGroup {
  deals: number;
  /** The carrier's annual premium where it gives one, the posted premium where it does not. */
  ap: number;
  /** Deals in this group priced from the post because the carrier gives no premium. */
  postedPremiumDeals: number;
}
export interface IpWindow {
  posted: { deals: number; ap: number };
  groups: Record<IpGroupKey, IpGroup>;
}
export interface IpProductionPayload {
  agentId: string;
  asOf: string | null;
  d30: IpWindow;
  y1: IpWindow;
  carriersRead: Array<{ carrier: string; lastSeenOn: string | null }>;
}

/** Everything that is not IP, in the order it is shown. */
export const IP_REST: Array<Exclude<IpGroupKey, "ip">> = ["pending", "at_risk", "fell_off", "none", "unreadable", "unclear", "waiting"];
export const IP_GROUP_LABELS: Record<Exclude<IpGroupKey, "ip">, string> = {
  pending: "Pending with the carrier",
  at_risk: "Issued, payment at risk",
  fell_off: "Fell off",
  none: "On no carrier record",
  unreadable: "A carrier we cannot read",
  unclear: "On a record, status unclear",
  waiting: "Too new to check",
};

const BAD = "the IP production reply was not in the expected shape";
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
function count(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(BAD);
  return v;
}
/** A part that is absent reads as empty; a part in any other shape is a failed read. */
function part(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw new Error(BAD);
  return value;
}
function readWindow(raw: unknown): IpWindow {
  const window = part(raw);
  const posted = part(window.posted);
  const groups = part(window.groups);
  const read = (key: IpGroupKey): IpGroup => {
    const g = part(groups[key]);
    return { deals: count(g.deals), ap: count(g.ap), postedPremiumDeals: count(g.posted_premium_deals) };
  };
  return {
    posted: { deals: count(posted.deals), ap: count(posted.ap) },
    groups: Object.fromEntries(IP_GROUPS.map(key => [key, read(key)])) as Record<IpGroupKey, IpGroup>,
  };
}

/** A reply in any other shape is a failed read, never a row of zeros. */
export function parseIpProduction(raw: unknown): IpProductionPayload {
  if (!isObject(raw) || typeof raw.agent_id !== "string" || !isObject(raw.windows)) throw new Error(BAD);
  const read = raw.carriers_read ?? [];
  if (!Array.isArray(read)) throw new Error(BAD);
  return {
    agentId: raw.agent_id,
    asOf: typeof raw.as_of === "string" ? raw.as_of : null,
    d30: readWindow(raw.windows.d30),
    y1: readWindow(raw.windows.y1),
    carriersRead: read.map(item => {
      if (!isObject(item) || typeof item.carrier !== "string") throw new Error(BAD);
      return { carrier: item.carrier, lastSeenOn: typeof item.last_seen_on === "string" ? item.last_seen_on : null };
    }),
  };
}
