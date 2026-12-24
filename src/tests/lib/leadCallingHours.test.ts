import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

// MP-LEAD-CALLING-HOURS (2026-11-10). Sam: "every day at 7 PM, hide everyone's leads in the
// portal since they can't be worked at that moment." 7 PM in the LEAD's time zone — 7 PM in
// Phoenix is 9 PM in Florida. Window boundaries are proven live in the migration's own test run
// (6:59 vs 7:00 PM, FL panhandle opens an hour after Miami, area-code fallback, unknown = strictest).
// Sam 2026-12-23: "stop limiting people's calling hours" and "make sure you can see all of his calls, including
// his scheduled calls". Now the legal max (8 AM-9 PM, stricter state law kept) and leads stay listed after hours;
// only the Call button and work mode wait for the client's hours.
describe("calling hours in the agent portal", () => {
  const sql = read("supabase/migrations/20261111010000_lead_calling_hours.sql");
  const legalMax = read("supabase/migrations/20261224010000_calling_hours_legal_max.sql");
  const stateLaw = read("supabase/migrations/20261224021500_calling_hours_state_law.sql");
  const revealSql = read("supabase/migrations/20261130092000_my_leads_phone_gate.sql");
  const page = read("src/pages/MyLeads.tsx");

  it("the server decides: 8 AM to 7 PM local, closing by the eastern zone and opening by the western", () => {
    expect(sql).toContain("t.le::time < time '19:00' and t.lw::time >= time '08:00'");
    expect(sql).toContain("coalesce(t.tz_east, 'America/New_York')");
    expect(sql).toContain("coalesce(t.tz_west, 'America/Los_Angeles')");
    expect(sql).toMatch(/\('FL', 'America\/New_York', 'America\/Chicago'\)/);
    expect(sql).toMatch(/\('AZ', 'America\/Phoenix', 'America\/Phoenix'\)/);
    expect(sql).toContain("callable_now boolean, callable_at timestamptz");
  });

  it("the legal max: 9 PM close, 8 PM or earlier where state law says, never later than 9 PM", () => {
    expect(legalMax).toContain("else time '21:00'");
    expect(legalMax).toContain("('AL', 'CT', 'FL', 'IN', 'LA', 'MD', 'MA', 'MS', 'NV', 'OK', 'UT', 'WA', 'WY') then time '20:00'");
    expect(legalMax).not.toMatch(/time '2[2-3]:/);
  });

  // The stock dialer list behind the 9 PM change missed these. Boundaries were proven live, before and after.
  it("state law: OR closes 8 PM, MN and NM open 9 AM, RI Saturday 10-5, no holiday calls in AL LA PA RI UT", () => {
    expect(stateLaw).toContain("'NV', 'OK', 'OR', 'UT', 'WA', 'WY') then time '20:00'");
    expect(stateLaw).toContain("('CT', 'IN', 'ME', 'MN', 'NM', 'NV', 'PA',");
    expect(stateLaw).toContain("(p_dow = 6 and s.st = 'RI') then time '10:00'");
    expect(stateLaw).toContain("(p_dow = 6 and s.st = 'RI') then time '17:00'");
    expect(stateLaw.match(/in \('AL', 'LA', 'PA', 'RI', 'UT'\) and public\.lead_calling_holiday/g)).toHaveLength(2);
    expect(stateLaw).not.toMatch(/time '2[2-3]:/);
  });

  it("closed leads stay on To call, but leave the pack's Work button and work mode", () => {
    expect(page).toContain('s === "open" ? isOpenLead(r.status) && !heldReason(r)');
    expect(page).toContain('const dialable = visible.filter(r => inView(r, "open") && callableNow(r) && leadHasPhone(r));');
    // Both the button snapshot and the live work-mode queue must reapply the
    // server hours/hold gate. Additional priority and valid-phone checks are
    // intentional, and must not replace callableNow.
    expect(page).toContain('const fresh = selected.filter((r) => r.status === "new" && callableNow(r) &&');
    expect(page).toContain('setWorkLeadIds(new Set(fresh.map((r) => r.item_id)))');
    expect(page).toContain('const queue = pack.filter((r) => r.status === "new" && callableNow(r) &&');
  });

  it("a closed lead cannot reveal a phone or render a Call link", () => {
    expect(page).toContain("const allowCall = canDial(l.status) && hoursOpen && leadHasPhone(l)");
    expect(page).toContain("allowCall ? dialControl(l)");
    expect(page).toContain("const cur = queue[0] ?? null");
    expect(revealSql).toContain("r.callable_now is true");
  });

  it("closed leads stay under All so a 6:58 PM call can still be logged, and the agent is told why", () => {
    expect(page).toContain('const inView = (r: MyLead, s: Show) => s === "all" ||');
    expect(page).toContain('data-testid="calling-hours-closed"');
    expect(page).toContain('data-testid="work-mode-hours-closed"');
  });

  it("an older server without the clock flag still honors known contact holds", () => {
    expect(page).toContain('const callableNow = (r: Pick<MyLead, "callable_now" | "attrs" | "status">) => r.callable_now !== false && !heldReason(r);');
  });

  it("progress counts results, not leads waiting for morning", () => {
    expect(page).toContain('const workedN = pack.filter((r) => r.status !== "new").length;');
  });
});
