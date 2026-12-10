import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerProductionWorklist } from "@/components/dashboard/OwnerProductionWorklist";
import { useOwnerProductionWorklist } from "@/hooks/useOwnerProductionWorklist";
import { isOnTrack } from "@/hooks/useDashboardContacts";
import type { OwnerProductionWorklist as Worklist, ProductionHire } from "@/lib/ownerProductionWorklist";

const rpc = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("sonner", () => ({ toast }));

const hire: ProductionHire = {
  agent_id: "alpha", name: "Alpha Agent", manager_name: "Samuel James", licensed: false, has_license_state: false,
  inactive_reason: null, hire_age: 12, hire_day: "2026-11-28", in_range: true, field_due: "2026-11-29",
  deal_due: "2026-12-01", field_day: null, first_deal: null, paid_day: null, recorded_paid_day: null, statement_ref: null, hit_days: 0, calls_7d: 0,
  contracting_state: "required_complete", lead_grant_at: "2026-11-28", training_complete: false,
  follow_up_on: "2026-11-30", follow_up_note: "Monday priority hire.",
};

const names: Record<string, string> = { alpha: "Alpha Agent", bravo: "Bravo Agent" };

function setup(onTrackAt: Record<string, string | null> = {}) {
  const marks = { ...onTrackAt };
  const data: Worklist = {
    today: "2026-12-10", deals_goal: 1, licensed_hires_today: 0, producers_at_goal_today: 0,
    production_degraded: false, has_verified_payouts: true, producers: [],
    hires: [hire, { ...hire, agent_id: "bravo", name: "Bravo Agent" }],
  };
  rpc.mockImplementation((name: string, args: { p_agent_ids?: string[]; p_agent_id?: string; p_action?: string }) => {
    const resolve = (value: unknown) => ({ abortSignal: vi.fn().mockResolvedValue({ data: value, error: null }) });
    if (name === "team_dashboard_contacts") {
      return resolve(args.p_agent_ids!.map((id) => ({ agent_id: id, name: names[id], talked_at: null, instagram: null })));
    }
    if (name === "team_dashboard_contact_extras") {
      return resolve(args.p_agent_ids!.map((id) => ({ agent_id: id, phone: null, not_returning_at: null, on_track_at: marks[id] ?? null })));
    }
    if (name === "set_team_dashboard_contact") {
      marks[args.p_agent_id!] = args.p_action === "on_track" ? new Date().toISOString() : null;
      return Promise.resolve({ data: { agent_id: args.p_agent_id, name: names[args.p_agent_id!], talked_at: null, not_returning_at: null, on_track_at: marks[args.p_agent_id!] }, error: null });
    }
    return resolve(data);
  });
  function View() {
    const query = useOwnerProductionWorklist("2026-11-01", "2026-12-10", "owner", true);
    return <OwnerProductionWorklist query={query} label="December" viewer="owner" />;
  }
  render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><View /></QueryClientProvider></MemoryRouter>);
}

const rows = async () => within(await screen.findByRole("list", { name: "Hire worklist" })).getAllByRole("listitem");

describe("On track", () => {
  beforeEach(() => { rpc.mockReset(); toast.success.mockReset(); });

  it("marks an overdue agent on track, moves them below the next agent and offers Undo", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Mark Alpha Agent on track" }));

    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_team_dashboard_contact", { p_agent_id: "alpha", p_action: "on_track" }));
    await waitFor(async () => expect((await rows())[0]).toHaveTextContent("Bravo Agent"));
    const [next, done] = await rows();
    expect(next).not.toHaveAttribute("data-on-track");
    expect(done).toHaveAttribute("data-on-track", "true");
    expect(within(done).getByText("On track")).toBeVisible();
    expect(within(done).queryByRole("button", { name: "Mark Alpha Agent on track" })).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Alpha Agent is on track", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));

    fireEvent.click(within(done).getByRole("button", { name: "Undo on track for Alpha Agent" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_team_dashboard_contact", { p_agent_id: "alpha", p_action: "off_track" }));
    expect(await screen.findByRole("button", { name: "Mark Alpha Agent on track" })).toBeVisible();
  });

  it("keeps a saved mark after a reload", async () => {
    setup({ alpha: new Date().toISOString() });
    await waitFor(async () => expect((await rows())[1]).toHaveAttribute("data-on-track", "true"));
    expect((await rows())[1]).toHaveTextContent("Alpha Agent");
  });

  it("lasts a week, then asks again", () => {
    const now = Date.parse("2026-12-10T18:00:00Z");
    expect(isOnTrack({ on_track_at: "2026-12-04T18:00:01Z" }, now)).toBe(true);
    expect(isOnTrack({ on_track_at: "2026-12-03T18:00:00Z" }, now)).toBe(false);
    expect(isOnTrack({ on_track_at: null }, now)).toBe(false);
    expect(isOnTrack(undefined, now)).toBe(false);
  });
});
