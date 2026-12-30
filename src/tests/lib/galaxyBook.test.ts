import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Array<{ id: string }>, fail: false, calls: [] as unknown[][] }));
vi.mock("@/integrations/supabase/client", () => {
  const query: Record<string, unknown> = {};
  for (const name of ["select", "neq", "is", "in", "order"]) query[name] = (...args: unknown[]) => { db.calls.push([name, ...args]); return query; };
  query.range = (from: number, to: number) => Promise.resolve(db.fail ? { data: null, error: new Error("down") } : { data: db.rows.slice(from, to + 1), error: null });
  return { supabase: { from: () => query } };
});
import { loadGalaxySales, mergeBook, policyKey } from "@/lib/galaxyBook";

const row = (id: string, source: string, policy_number: string | null) => ({ id, source, policy_number });
const ids = (rows: Array<{ id: string }>) => rows.map(item => item.id);

describe("mergeBook", () => {
  it("lists a sale posted in Galaxy that no import has", () => {
    expect(ids(mergeBook([row("g1", "apex_native", "A1")], [row("al", "agentlink", "B2")]))).toEqual(["g1", "al"]);
  });
  it("keeps the Galaxy sale and drops its imported copy, however the number is typed", () => {
    expect(ids(mergeBook([row("g1", "apex_native", "TA-909 389")], [row("al", "agentlink", "ta909389")]))).toEqual(["g1"]);
  });
  it("lets the import keep an older copied record, and fills in the ones it lacks", () => {
    const sales = [row("old", "agent_link", "A1"), row("gap", "agent_link", "C3")];
    expect(ids(mergeBook(sales, [row("al", "agentlink", "A1")]))).toEqual(["gap", "al"]);
  });
  it("never treats two blank policy numbers as the same policy", () => {
    const sales = [row("g1", "apex_native", ""), row("g2", "agent_link", null)];
    expect(ids(mergeBook(sales, [row("al", "agentlink", " ")]))).toEqual(["g1", "g2", "al"]);
    expect(policyKey(null)).toBe("");
  });
});

describe("loadGalaxySales", () => {
  beforeEach(() => { db.rows = []; db.fail = false; db.calls = []; });

  it("reads every page and leaves out drafts and marked duplicates", async () => {
    db.rows = Array.from({ length: 1201 }, (_, i) => ({ id: `d${i}` }));
    await expect(loadGalaxySales(null)).resolves.toHaveLength(1201);
    expect(db.calls).toContainEqual(["neq", "status", "draft"]);
    expect(db.calls).toContainEqual(["is", "duplicate_of_deal_id", null]);
    expect(db.calls.some(call => call[0] === "in")).toBe(false);
  });
  it("keeps a manager to their own team", async () => {
    await loadGalaxySales(["a1", "a2"]);
    expect(db.calls).toContainEqual(["in", "agent_id", ["a1", "a2"]]);
  });
  it("reports a failed read instead of returning a short list", async () => {
    db.fail = true;
    await expect(loadGalaxySales(null)).rejects.toThrow("down");
  });
  it("reads nothing for someone with no agent record", async () => {
    await expect(loadGalaxySales([])).resolves.toEqual([]);
  });
});
