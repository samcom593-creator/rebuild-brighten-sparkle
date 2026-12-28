import type { DialerCommand } from "@/lib/galaxyDialer";

/** A teammate an agent can ring into a live call (RPC galaxy_dialer_helpers, migration 20261210050000). */
export type Helper = { agent_id: string; name: string; phone: string; on_dialer: boolean; deals_30d: number; owner: boolean };
export type HelperOnCall = { name: string; at: number; confirmed?: boolean };
export const HELPERS_KEY = ["galaxy-dialer", "helpers"];

/** A helper row as the server sends it: a teammate with neither a display name nor an agent code has a null name. */
export type HelperRow = Omit<Helper, "name"> & { name: string | null };

/** Every helper with a name to show, so nothing on a live call screen breaks on a blank one. */
export function normalizeHelpers(rows: readonly HelperRow[] | null | undefined): Helper[] {
  return (rows ?? []).map((h) => ({ ...h, name: h.name?.trim() || "Teammate" }));
}

/** Teammates whose name matches every typed word. Empty search keeps the server's order: on the dialer first, then closers. */
export function matchHelpers(list: Helper[], q: string): Helper[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((h) => words.every((w) => (h.name ?? "").toLowerCase().includes(w)));
}

/** The order the Bring-in panel sends. Kept here so the call screen only forwards. */
export function bringInCommand(h: Helper): DialerCommand {
  return { fn: "bring_in", phone: h.phone };
}
