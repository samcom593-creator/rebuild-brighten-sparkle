import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { callFirstLine, type CallFirstItem } from "@/lib/galaxyDialer";

// Call these first: an agent's own call-backs (the dialer never rings them by itself) and warm leads for the closers.
describe("call these first", () => {
  const base: CallFirstItem = { id: "1", kind: "callback", phone10: "6025550100" };

  it("says whose call-back it is and what they asked", () => {
    expect(callFirstLine({ ...base, first_name: "DANIEL", reason: "after lunch" })).toEqual({ name: "Daniel", why: "Your call-back: after lunch" });
    expect(callFirstLine({ ...base, reason: "  " })).toEqual({ name: "", why: "Your call-back is due" });
  });

  it("says why a warm lead is first", () => {
    expect(callFirstLine({ ...base, kind: "warm", first_name: "maria", reason: "Pushed back on price before" }).why).toBe("Pushed back on price before");
    expect(callFirstLine({ ...base, kind: "warm" }).why).toBe("Talked with us before");
    expect(callFirstLine({ ...base, kind: "warm", reason: "x".repeat(200) }).why).toHaveLength(90);
  });

  it("labels private policyholder records without claiming a verified policy", () => {
    expect(callFirstLine({ ...base, kind: "policyholder", reason: "Policyholder · Americo · $49.99/mo · Face unknown" }).why)
      .toBe("Policyholder · Americo · $49.99/mo · Face unknown");
    expect(callFirstLine({ ...base, kind: "policyholder" }).why).toBe("Reported policyholder");
  });

  it("only the agent's own rows, only the Mac writes, anon shut out", () => {
    const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261212001500_dialer_call_first.sql"), "utf8");
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on table public\.dialer_call_first from anon, authenticated/);
    expect(sql.match(/l\.user_id = \(select auth\.uid\(\)\) and l\.active/g)).toHaveLength(2);
    expect(sql).toMatch(/revoke all on function public\.galaxy_my_call_first\(\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.galaxy_call_first_done\(bigint\) from public, anon/);
    expect(sql).toMatch(/order by q\.kind = 'warm', q\.due_at/);
  });
});
