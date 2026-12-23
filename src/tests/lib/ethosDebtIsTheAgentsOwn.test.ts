/**
 * An agent's chargeback balance is what Ethos says THAT agent owes. Rows marked debt_outstanding come from the
 * owner's Ethos login and are the owner's debt; a policy's chargeback also takes back the upline's override.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chargebackTile } from "@/components/finances/MoneyBoard";
import { isAgentsOwnCharge } from "@/components/dashboard/AgentPeerAndChargebackCards";

const base = { outstanding_count: 0, covered: 0, covered_count: 0, read_on: "2026-12-22" };

describe("chargeback balance tile", () => {
  it("says what is owed and when it was read", () => {
    expect(chargebackTile({ ...base, outstanding: 922.74 })).toEqual({ known: true, tone: "red", hint: "You owe Ethos this as of Dec 22" });
  });
  it("says Clear only when Ethos gave a zero", () => {
    expect(chargebackTile({ ...base, outstanding: 0 }).hint).toMatch(/^Clear as of Dec 22/);
    for (const read_on of ["2026-12-22", null]) {
      const t = chargebackTile({ ...base, read_on, outstanding: null });
      expect(t.known).toBe(false);
      expect(t.tone).not.toBe("green");
      expect(t.hint).not.toMatch(/clear/i);
    }
  });
});

describe("dashboard chargeback card", () => {
  const row = (status: string | null, source = "comp_ledger") => ({ agent_name: "Pat Lee", status, source });
  it("keeps the agent's own charges and drops the upline's and the owner's", () => {
    expect(isAgentsOwnCharge(row("paid_to:Pat Lee"))).toBe(true);
    expect(isAgentsOwnCharge(row("paid_to:Riley Ray"))).toBe(false);
    expect(isAgentsOwnCharge(row("Outstanding", "debt_outstanding"))).toBe(false);
    expect(isAgentsOwnCharge(row("Outstanding", "statement"))).toBe(true);
  });
});

describe("galaxy_my_money_extras", () => {
  it("reads the agent's debt from the Ethos agent sheet, never from the owner's outstanding rows", () => {
    const dir = path.resolve(__dirname, "../../../supabase/migrations");
    const file = fs.readdirSync(dir).filter((f) => /^\d{14}_.*\.sql$/.test(f)).sort().reverse()
      .find((f) => /create or replace function public\.galaxy_my_money_extras\(/i.test(fs.readFileSync(path.join(dir, f), "utf8")))!;
    const sql = fs.readFileSync(path.join(dir, file), "utf8").replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/ethos_live_production/);
    expect(sql).not.toMatch(/'Outstanding'/);
  });
});
