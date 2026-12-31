import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));

import { queryClient } from "@/shared/api/queryClient";
import { leadAccessKey, warmLeadAccess } from "@/hooks/useLeadAccess";

const cleared = { allowed: true, workspace_eligible: true, license_verified: true, license_required: true,
  course_complete: true, course_required: false, has_recorded_sale: true, course_passed_count: 6 };

afterEach(() => { queryClient.clear(); rpc.mockReset(); });

describe("early lead clearance", () => {
  it("asks once, for clearance only, under the key the gate reads", async () => {
    rpc.mockResolvedValue({ data: cleared, error: null });
    await Promise.all([warmLeadAccess("agent-1"), warmLeadAccess("agent-1")]);
    expect(rpc.mock.calls).toEqual([["galaxy_lead_access"]]);
    expect(queryClient.getQueryData(leadAccessKey("agent-1"))).toEqual(cleared);
    expect(queryClient.getQueryData(leadAccessKey("agent-2"))).toBeUndefined();
  });

  it("never stores a malformed answer as clearance", async () => {
    rpc.mockResolvedValue({ data: { allowed: true }, error: null });
    vi.useFakeTimers();
    const done = warmLeadAccess("agent-1");
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
    expect(queryClient.getQueryData(leadAccessKey("agent-1"))).toBeUndefined();
  });

  it("starts with the My Leads page code and never requests the lead list there", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const early = app.slice(app.indexOf("const EARLY_PAGE_CODE"), app.indexOf("function QueryShell"));
    expect(early).toContain("warmLeadAccess(userId)");
    expect(early).not.toMatch(/my_lead_list|fetchMyLeads/);
  });
});
