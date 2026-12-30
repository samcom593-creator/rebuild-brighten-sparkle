import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A licensed hire with no NPN is parked as needs_review / licensed_hire_npn_missing. Until this migration nothing
// ever cleared that, so saving the NPN left the Ethos request parked for good.
const sql = readFileSync("supabase/migrations/20261217133000_release_licensed_hire_on_first_npn.sql", "utf8");

describe("first NPN releases a parked licensed hire", () => {
  it("clears only the missing-NPN review, on the first valid NPN", () => {
    const when = sql.slice(sql.indexOf("create trigger contracting_intakes_release_on_first_npn"), sql.indexOf("execute function public.fn_release_intake_on_first_npn"));
    expect(when).toContain("before update of npn on public.contracting_intakes");
    expect(when).toContain("old.npn is null");
    expect(when).toContain("new.npn ~ '^[0-9]{5,10}$'");
    expect(when).toContain("new.status = 'needs_review' and new.review_reason = 'licensed_hire_npn_missing'");
  });
  it("sends MGN no correction for someone MGN never received", () => {
    const flag = sql.indexOf("v_first_npn := v_cur_npn is null;");
    const overwrite = sql.indexOf("v_cur_npn := coalesce(v_npn, v_cur_npn);");
    const guard = sql.indexOf("if not v_first_npn then");
    const insert = sql.indexOf("insert into public.contracting_agent_updates");
    expect(flag).toBeGreaterThan(-1);
    expect(flag).toBeLessThan(overwrite);
    expect(guard).toBeLessThan(insert);
    expect(sql.slice(guard, sql.indexOf("end if;", guard))).toContain("'ethos_updates'");
  });
  it("offers the application NPN only for a licensed person with none on file, matched on login email", () => {
    expect(sql).toContain("'application_npn',case when b.npn is null and c.licensed_once");
    expect(sql).toContain("lower(btrim(ap.email))=lower(btrim(u.email))");
  });
});
