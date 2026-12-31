import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261230082533_lead_desk_reads.sql", "utf8");

it("keeps recipient gates and makes both fallback lookups indexable", () => {
  expect(sql).toContain("where (select public.can_view_sold_calls())");
  expect(sql).toContain("galaxy_operations.lead_recipient_available(a.user_id)");
  expect(sql).toContain("not public.fn_agent_is_roster_excluded(a.id)");
  expect(sql).toContain("partial_applications_lead_phone");
  expect(sql).toContain("partial_applications_lead_email");
});

it("evaluates seats once for the owner's list and waiting claims", () => {
  expect(sql.match(/dialer_seat_eval\(\)/g)).toHaveLength(1);
  expect(sql).toContain("with seats as materialized");
  expect(sql).toContain("not public.is_owner()");
});

it("retains team authorization and shares the same grading rules with a scoped card", () => {
  expect(sql).toContain("public.crm_can_read_agent_scope(a.id)");
  expect(sql).toContain("revoke all on function galaxy_operations.free_leads_status_for(uuid) from public, anon, authenticated");
  expect(sql).toContain("galaxy_operations.free_leads_status_for(null::uuid)");
  expect(sql).toContain("from galaxy_operations.free_leads_status_for(p_agent_id) s");
  expect(sql).toContain("a.id=p_agent_id");
  expect(sql).toContain("coalesce(aliases.canonical_agent_id,v.agent_id)");
});
