import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "../../../supabase/migrations");

/** The newest migration that defines the function is the one that ends up live. */
function newestBody(name: string): string {
  const def = new RegExp(`create or replace function public\\.${name}\\s*\\(`, "i");
  const file = fs.readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f)).sort().reverse()
    .find((f) => def.test(fs.readFileSync(path.join(DIR, f), "utf8")));
  expect(file, `${name} is not defined in any migration`).toBeTruthy();
  const sql = fs.readFileSync(path.join(DIR, file!), "utf8").replace(/--[^\n]*/g, "");
  const rest = sql.slice(sql.search(def));
  const tag = /as\s+(\$\w*\$)/i.exec(rest)!;
  const open = tag.index + tag[0].length;
  return rest.slice(open, rest.indexOf(tag[1], open));
}

describe("contracting requests carry the approved commission level", () => {
  it("prefers the approved level over the agent row's default when an intake is saved", () => {
    expect(newestBody("fn_enrich_contracting_intake"))
      .toMatch(/new\.comp_percentage := coalesce\(public\.fn_approved_contract_pct\(v_agent\.id\), v_agent\.comp_percentage\)/);
  });

  it("counts only levels a person approved, never a carrier-reported maximum", () => {
    const body = newestBody("fn_approved_contract_pct");
    expect(body).toContain("'admin_ui', 'manager_ui'");
    expect(body).not.toContain("agentlink_carrier_max");
  });

  it("moves waiting requests only: delivered, in-flight and needs_review rows stay", () => {
    const body = newestBody("fn_sync_waiting_intake_comp");
    expect(body).toContain("ci.status = 'accepted'");
    expect(body).toContain("d.state in ('delivered', 'accepted', 'attempting', 'unknown_outcome')");
  });
});
