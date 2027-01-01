import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = "supabase/migrations/";
const PATCH = "20261231203000_stale_source_warning.sql";
const OLD = "where upper(verdict) in ('DARK', 'DYING')";

describe("the delayed-production warning ignores closed sources", () => {
  const sql = readFileSync(DIR + PATCH, "utf8");

  it("stops counting a source 60 days after its last deal, in both owner reads", () => {
    expect(sql).toContain(`${OLD} and days_dark <= 60 and origin <> 'shared_deal'`);
    expect(sql).toContain("public.owner_production_worklist(date,date)");
    expect(sql).toContain("public.owner_daily_roster()");
  });

  it("no later migration puts the rule that never clears back", () => {
    const later = readdirSync(DIR).filter(f => f.endsWith(".sql") && f > PATCH);
    const undone = later.filter(f => readFileSync(DIR + f, "utf8").includes(`${OLD})`));
    expect(undone).toEqual([]);
  });
});
