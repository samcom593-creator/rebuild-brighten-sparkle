import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { HireFollowUpRoster } from "@/components/dashboard/HireFollowUpRoster";
import { OwnerProductionWorklist } from "@/components/dashboard/OwnerProductionWorklist";
import { useOwnerProductionWorklist } from "@/hooks/useOwnerProductionWorklist";
import { productionPriorities } from "@/lib/ownerProductionWorklist";
import type { OwnerProductionWorklist as Worklist, ProductionHire } from "@/lib/ownerProductionWorklist";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const hire: ProductionHire = {
  agent_id: "one", name: "New hire", manager_name: "Coach", licensed: true, has_license_state: true,
  inactive_reason: null, hire_age: 5, hire_day: "2026-11-25", in_range: true, field_due: "2026-11-25",
  deal_due: "2026-11-27", field_day: null, first_deal: null, paid_day: null, recorded_paid_day: null, statement_ref: null, hit_days: 0, calls_7d: 0,
  contracting_state: "required_complete", lead_grant_at: "2026-11-25", training_complete: false,
  follow_up_on: null, follow_up_note: null,
};

function setup(hires: ProductionHire[], withFallback = false, report: Partial<Worklist> = {}) {
  const data: Worklist = {
    today: "2026-11-29", deals_goal: 1, licensed_hires_today: 0, producers_at_goal_today: 0,
    production_degraded: true, has_verified_payouts: false, hires, producers: [], ...report,
  };
  if (!withFallback) rpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data, error: null }) });
  function View() {
    const query = useOwnerProductionWorklist("2026-11-01", "2026-11-29", "owner", true);
    return <OwnerProductionWorklist query={query} label="November" fallback={withFallback && <HireFollowUpRoster start="2026-11-01" end="2026-11-29" viewer="owner" />} />;
  }
  render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><View /></QueryClientProvider></MemoryRouter>);
}

describe("Owner production worklist", () => {
  it("prioritizes overdue hires, gives training a direct destination and keeps carryover separate", async () => {
    setup([hire, { ...hire, agent_id: "young", name: "Newest hire", hire_age: 1, field_due: "2026-12-01", deal_due: "2026-12-02" },
      { ...hire, agent_id: "old", name: "Earlier hire", in_range: false }]);
    const list = await screen.findByRole("list", { name: "Hire worklist" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("New hire");
    expect(rows[0]).toHaveTextContent("Overdue since Nov 25");
    expect(within(rows[0]).getByRole("link", { name: "Review training and field entry" }))
      .toHaveAttribute("href", "/dashboard/training/progress?agentId=one");
    fireEvent.click(screen.getByRole("button", { name: "Day 1" }));
    expect(screen.getByText("Newest hire")).toBeVisible();
    expect(screen.queryByText("New hire")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /earlier unresolved/i }));
    expect(screen.getByText("Earlier hire")).toBeVisible();
  });

  it("puts Day 1 field evidence ahead of a late first call in the conversion count", async () => {
    setup([
      { ...hire, field_day: "2026-11-25" },
      { ...hire, agent_id: "late", name: "Late first call", field_day: "2026-11-26" },
    ]);
    const milestone = await screen.findByRole("button", { name: /1 in field by Day 1/i });
    fireEvent.click(milestone);
    expect(screen.getByText("New hire")).toBeVisible();
    expect(screen.queryByText("Late first call")).not.toBeInTheDocument();
  });

  it("shows a single failed read with a working manual retry", async () => {
    rpc.mockClear();
    const abortSignal = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement due to statement timeout" },
    });
    rpc.mockReturnValueOnce({ abortSignal });
    setup([hire]);

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    fireEvent.click(retry);
    expect(await screen.findByText("New hire")).toBeVisible();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("saves a hire follow-up when production milestones time out", async () => {
    const savedNote = "Confirm the first calling block.";
    let followUpNote: string | null = null;
    rpc.mockImplementation((name, args) => {
      if (name === "owner_record_production_followup") {
        followUpNote = args.p_note;
        return Promise.resolve({ error: null });
      }
      if (name === "owner_hire_followup_roster") {
        return { abortSignal: vi.fn().mockResolvedValue({
          data: { today: "2026-11-29", hires: [{
            ...hire, active: true, follow_up_note: followUpNote, follow_up_on: followUpNote ? "2026-11-29" : null,
          }] }, error: null,
        }) };
      }
      return { abortSignal: vi.fn().mockResolvedValue({ data: null, error: { code: "57014" } }) };
    });
    setup([], true);

    fireEvent.click(await screen.findByRole("button", { name: "Set follow-up for New hire" }));
    fireEvent.change(screen.getByLabelText("What happens next"), { target: { value: savedNote } });
    fireEvent.click(screen.getByRole("button", { name: "Save follow-up" }));
    expect(await screen.findByRole("button", { name: "Edit follow-up for New hire" })).toBeVisible();
    expect(screen.getByText(savedNote, { exact: false })).toBeVisible();
    expect(rpc).toHaveBeenCalledWith("owner_record_production_followup", {
      p_agent_id: "one", p_next_on: "2026-11-29", p_note: savedNote,
    });
    expect(screen.getByText("Production milestones could not load.")).toBeVisible();
  });

  it("counts a first posted deal and surfaces the missing commission evidence separately", async () => {
    setup([{ ...hire, field_day: "2026-11-26", first_deal: "2026-11-27" }]);
    expect(await screen.findByRole("link", { name: "Verify first commission" })).toBeVisible();
    expect(screen.getByRole("button", { name: /1 first deal/i })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Record verified commission" }));
    expect(screen.getByLabelText("Carrier statement reference")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save commission" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /0 first commission/i }));
    expect(screen.getByText(/commission ledger has no confirmed payments/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Review first deals" }));
    expect(screen.getByRole("button", { name: /1 first deal/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Record verified commission" })).toBeVisible();
  });

  it("explains quiet deal sources and shows the evidence for the earliest payment", async () => {
    setup([
      { ...hire, first_deal: "2026-11-25", paid_day: "2026-11-27", recorded_paid_day: "2026-11-27" },
      { ...hire, agent_id: "two", name: "Another hire", first_deal: "2026-11-25",
        paid_day: "2026-11-26", recorded_paid_day: "2026-11-28" },
    ], false, { has_verified_payouts: true, stale_production_sources: [{ origin: "agentcloud_producer", last_posted: "2026-09-28" }] });
    fireEvent.click(await screen.findByText("See affected sources"));
    expect(screen.getByText(/AgentCloud · Last deal Sep 28/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /2 first commission/i }));
    expect(screen.getByText(/First commission Nov 27 · Carrier statement/)).toBeVisible();
    expect(screen.getByText(/First commission Nov 26 · Commission ledger/)).toBeVisible();
    expect(screen.queryByText(/no confirmed payments|no recent deal posts/i)).not.toBeInTheDocument();
  });
});


it("keeps late checkpoints open after scheduling and excludes exits", () => {
  const priorities = productionPriorities({
    today: "2026-11-29", deals_goal: 1, licensed_hires_today: 0, producers_at_goal_today: 0,
    production_degraded: false, has_verified_payouts: false, producers: [],
    hires: [{ ...hire, follow_up_on: "2026-12-04" }, { ...hire, agent_id: "two", manager_name: null },
      { ...hire, agent_id: "three", inactive_reason: "Exited" }],
  });
  expect(priorities.map(p => p.lane).sort()).toEqual(["Act today", "Needs ownership"]);
});
