/**
 * Ethos contract check (Sam, 2026-12-08): every agent who sells a policy must have their Ethos contract on
 * MGN's Ethos workbook, either submitted (New Agents, Sent To Ethos) or on the Needs Reparenting tab.
 *
 * Source: owner_ethos_contract_check() (definer, admin only): non-deactivated agents with a deal in 90 days.
 * The wording here is what the owner Home card prints; keep it plain.
 */

export const CONTRACT_STATES = ["missing", "not_sent", "needs_reparenting", "in_ethos", "submitted"] as const;
export type ContractState = (typeof CONTRACT_STATES)[number];

export const STATE_LABEL: Record<ContractState, string> = {
  missing: "No Ethos contract on the sheet",
  not_sent: "On New Agents, not sent to Ethos",
  needs_reparenting: "Needs reparenting",
  in_ethos: "In your Ethos hierarchy, not on the sheet",
  submitted: "Submitted to Ethos",
};

/** States that mean the agent can sell today with nothing at Ethos tying them to us. */
export const FLAGGED: ReadonlySet<ContractState> = new Set(["missing", "not_sent"]);

/** Flagged and not waived by Sam. */
export const isFlagged = (a: { state: ContractState; waiver: string | null }): boolean => FLAGGED.has(a.state) && !a.waiver;

export interface ContractAgent {
  agentId: string; name: string; state: ContractState; matchedBy: "npn" | "email" | "name" | null;
  sheetTab: string | null; sheetRow: number | null; npn: string | null; inEthosHierarchy: boolean;
  deals60d: number; ethosDeals60d: number; lastDealOn: string | null; manager: string | null;
  /** Sam's reason for not chasing this seller yet (e.g. unlicensed, queue cell). Waived sellers are not flagged. */
  waiver: string | null;
}
export interface ContractSheet {
  lastOkAt: string | null; lastTryAt: string | null; lastError: string | null; newAgents: number; needsReparenting: number;
}
export interface ContractPayload { asOf: string; sheet: ContractSheet; agents: ContractAgent[] }

const BAD = "The Ethos contract check returned an unexpected result.";
function obj(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(BAD);
  return value as Record<string, unknown>;
}
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

export function parseEthosContractCheck(raw: unknown): ContractPayload {
  const root = obj(raw);
  const sheet = obj(root.sheet ?? {});
  if (!Array.isArray(root.agents)) throw new Error(BAD);
  const agents = root.agents.map((item): ContractAgent => {
    const a = obj(item);
    const state = String(a.state) as ContractState;
    if (!CONTRACT_STATES.includes(state)) throw new Error(BAD);
    const matched = str(a.matchedBy);
    return {
      agentId: String(a.agentId), name: str(a.name) ?? "Unnamed agent", state,
      matchedBy: matched === "npn" || matched === "email" || matched === "name" ? matched : null,
      sheetTab: str(a.sheetTab), sheetRow: a.sheetRow == null ? null : num(a.sheetRow), npn: str(a.npn),
      inEthosHierarchy: a.inEthosHierarchy === true, deals60d: num(a.deals60d), ethosDeals60d: num(a.ethosDeals60d),
      lastDealOn: str(a.lastDealOn), manager: str(a.manager), waiver: str(a.waiver),
    };
  });
  return {
    asOf: String(root.asOf ?? ""),
    sheet: {
      lastOkAt: str(sheet.lastOkAt), lastTryAt: str(sheet.lastTryAt), lastError: str(sheet.lastError),
      newAgents: num(sheet.newAgents), needsReparenting: num(sheet.needsReparenting),
    },
    agents,
  };
}

export function countByState(agents: ContractAgent[]): Record<ContractState | "waived", number> {
  const out = { missing: 0, not_sent: 0, needs_reparenting: 0, in_ethos: 0, submitted: 0, waived: 0 };
  for (const a of agents) {
    if (a.waiver && FLAGGED.has(a.state)) out.waived += 1;
    else out[a.state] += 1;
  }
  return out;
}

function ago(iso: string, now: Date): { text: string; hours: number } {
  // Clamped: a clock ahead of the server never prints a negative age.
  const hours = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 3_600_000);
  if (hours < 1) {
    const minutes = Math.max(1, Math.round(hours * 60));
    return { text: `${minutes} minute${minutes === 1 ? "" : "s"} ago`, hours };
  }
  if (hours < 48) {
    const whole = Math.max(1, Math.round(hours));
    return { text: `${whole} hour${whole === 1 ? "" : "s"} ago`, hours };
  }
  const days = Math.max(0, Math.round(hours / 24));
  return { text: `${days} days ago`, hours };
}

/** "MGN's Ethos sheet read 12 minutes ago: 39 on New Agents, 58 on Needs Reparenting." Stale past 6 hours. */
export function sheetLine(sheet: ContractSheet, now = new Date()): { text: string; stale: boolean } {
  if (!sheet.lastOkAt) return { text: "MGN's Ethos sheet has not been read yet.", stale: true };
  const read = ago(sheet.lastOkAt, now);
  const counts = `${sheet.newAgents} on New Agents, ${sheet.needsReparenting} on Needs Reparenting`;
  const failed = sheet.lastError ? ` The last read failed: ${sheet.lastError}` : "";
  return { text: `MGN's Ethos sheet read ${read.text}: ${counts}.${failed}`, stale: read.hours > 6 || Boolean(sheet.lastError) };
}

export function agentDetail(a: ContractAgent): string {
  const parts = [`${a.deals60d} deal${a.deals60d === 1 ? "" : "s"} in 60 days (${a.ethosDeals60d} Ethos)`];
  if (a.lastDealOn) parts.push(`last ${a.lastDealOn.slice(0, 10)}`);
  if (a.manager) parts.push(`under ${a.manager}`);
  parts.push(a.npn ? `NPN ${a.npn}` : "no NPN on file");
  if (a.sheetTab && a.sheetRow) parts.push(`${a.sheetTab === "new_agents" ? "New Agents" : "Needs Reparenting"} row ${a.sheetRow}`);
  return parts.join(" · ");
}
