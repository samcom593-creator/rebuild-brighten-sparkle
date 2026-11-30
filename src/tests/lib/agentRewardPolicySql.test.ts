import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = (name: string) => readFileSync(resolve(process.cwd(), "supabase/migrations", name), "utf8");

describe("agent reward SQL policy", () => {
  it("keeps the $20,000 referral policy and sums live production", () => {
    const sql = migration("20261112000270_pkg2_referral_gate_live_production.sql");
    expect(sql).toContain("key='referral_unlock_threshold'),20000)");
    expect(sql).toContain("from public.mat_production_unified m");
    expect(sql).not.toMatch(/from public\.agentlink_book/);
  });

  const badges = migration("20260824150000_view_leak_lockdown_part2.sql");

  it.each([
    "alp-champion", "deal-machine", "referral-king", "presentation-pro", "top-closer", "rising-star",
  ])("defines %s on the server", (id) => {
    expect(badges).toContain(`'${id}'`);
  });

  it("scopes weekly badges to the caller and denies anonymous execution", () => {
    expect(badges).toContain("where a.user_id = auth.uid()");
    expect(badges).toContain("revoke all on function public.my_weekly_badges() from public, anon");
  });
});
