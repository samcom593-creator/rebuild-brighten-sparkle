import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TeamCheckInPanel } from "@/components/team/TeamCheckInPanel";
import { rosterRow } from "@/tests/helpers/teamRosterFixtures";
import type { TeamMember } from "@/lib/teamList";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));

const lead: TeamMember = { row: rosterRow({ agent_id: "lead", l30_deals: 2, l30_alp: 1000 }), facts: null };
const report: TeamMember = { row: rosterRow({ agent_id: "report", manager_id: "lead", full_name: "Jordan Report", l30_deals: 3, l30_alp: 2000 }), facts: null };

describe("My Team check-in panel", () => {
  it("opens the capture handoff, shows scoped team production and saves a dated commitment", async () => {
    rpc.mockImplementation((name) => Promise.resolve(name === "team_checkin_workspace" ? {
      data: {
        today: "2026-11-30", open_count: 1, due_count: 1, history: [], recent_checkins: [],
        deadlines: [{ key: "m1", agent_id: "report", name: "Jordan Report", action: "Verify the carrier reply",
          due_on: "2026-11-30", source: "Check-in", can_complete: true }],
      }, error: null,
    } : { error: null }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const openPerson = vi.fn();
    render(<QueryClientProvider client={client}><MemoryRouter>
      <TeamCheckInPanel member={lead} members={[lead, report]} today="2026-11-30" openPerson={openPerson} />
    </MemoryRouter></QueryClientProvider>);

    expect(screen.getByRole("link", { name: "Record check-in" })).toHaveAttribute("href", "/dashboard/team-recording?person=lead");
    expect(await screen.findByText(/Jordan Report · Verify the carrier reply/)).toBeInTheDocument();
    expect(screen.getByText(/1 open · 1 due/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Downline · 1 direct/));
    expect(screen.getByText(/\$2.0K AP · 3 deals in 30 days/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Jordan Report" }));
    expect(openPerson).toHaveBeenCalledWith("report");

    fireEvent.click(screen.getByRole("button", { name: "Add commitment" }));
    fireEvent.change(screen.getByLabelText("Next action"), { target: { value: "Book a coached field block" } });
    fireEvent.change(screen.getByLabelText("Deadline"), { target: { value: "2026-12-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save commitment" }));

    await waitFor(() => expect(rpc).toHaveBeenCalledWith("save_team_checkin", expect.objectContaining({
      p_agent_id: "lead", p_commitment: "Book a coached field block", p_due_on: "2026-12-01", p_complete: false,
    })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save commitment" })).not.toBeInTheDocument());
  });
});
