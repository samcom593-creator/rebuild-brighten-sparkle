import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DialerCommands from "@/pages/DialerCommands";

const db = vi.hoisted(() => ({ rpc: vi.fn(), allowed: true }));
vi.mock("@/hooks/useSamPrivateAccess", () => ({
  useSamPrivateAccess: () => ({ allowed: db.allowed, userId: "owner", isChecking: false }),
}));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: db.rpc } }));

const initialBoard = {
  agents: [{ id: "agent-1", name: "Test Producer", states: ["IL", "WI"] }],
  campaigns: ["Veterans-C", "Veterans-D"],
  commands: [],
  signed_in: [{ login: "unlinked-sample", last_call: null, reporting_linked: false }],
  seats: { total: 7, used: 6, as_of: "2026-11-30T20:23:36Z" },
  last_call: null,
  last_import: null,
};

function openCommands() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/dashboard/dialer-commands"]}>
      <Routes>
        <Route path="/dashboard/dialer-commands" element={<DialerCommands />} />
        <Route path="/dashboard" element={<p>Dashboard home</p>} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>);
}

describe("Dialer Commands", () => {
  beforeEach(() => {
    db.allowed = true;
    db.rpc.mockReset().mockImplementation((name: string) => Promise.resolve({
      data: name === "readymode_command_board" ? initialBoard : "command-1", error: null,
    }));
  });

  it("does not query the private command board if owner authorization is denied", async () => {
    db.allowed = false;
    openCommands();
    expect(await screen.findByText("Dashboard home")).toBeInTheDocument();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("shows a retry when a successful response is missing command board lists", async () => {
    db.rpc.mockResolvedValueOnce({ data: [], error: null });
    const user = userEvent.setup();
    openCommands();
    expect(await screen.findByRole("alert")).toHaveTextContent("The command list couldn’t load.");
    expect(screen.queryByText("No open commands.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No open commands.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("queues selected state and campaign scopes without claiming the route is live", async () => {
    const user = userEvent.setup();
    openCommands();
    expect(await screen.findByText("6 of 7 in use")).toBeInTheDocument();
    expect(screen.getByText("Needs identity match")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Action"), "assign_states");
    await user.type(screen.getByLabelText("Readymode login"), "sample");
    await user.selectOptions(screen.getByLabelText("Galaxy agent"), "agent-1");
    expect(screen.queryByRole("checkbox", { name: "Arizona" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Wisconsin" }));
    await user.click(screen.getByRole("checkbox", { name: "Veterans-D" }));
    await user.click(screen.getByRole("button", { name: "Queue command" }));
    await waitFor(() => expect(db.rpc).toHaveBeenCalledWith("readymode_queue_command", {
      p_kind: "assign_states", p_login: "sample", p_agent_id: "agent-1", p_agent_name: "",
      p_states: ["WI"], p_campaigns: ["Veterans-D"],
    }));
    expect(await screen.findByText("Command queued.")).toBeInTheDocument();
    expect(screen.queryByText("Verified", { selector: "span" })).not.toBeInTheDocument();
  });


  it("previews the exact proposed scope without writing and hides it when the scope changes", async () => {
    db.rpc.mockImplementation((name: string) => Promise.resolve({
      data: name === "readymode_command_board" ? initialBoard : {
        numbers: 25, overlap: 2, inventory_at: null, by_state: { WI: 25 }, pending_overlap: 1,
      },
      error: null,
    }));
    const user = userEvent.setup();
    openCommands();
    await screen.findByText("6 of 7 in use");
    await user.selectOptions(screen.getByLabelText("Action"), "assign_states");
    await user.type(screen.getByLabelText("Readymode login"), "sample");
    await user.selectOptions(screen.getByLabelText("Galaxy agent"), "agent-1");
    await user.click(screen.getByRole("checkbox", { name: "Wisconsin" }));
    await user.click(screen.getByRole("button", { name: "Veterans C+D" }));
    await user.click(screen.getByRole("button", { name: "Preview route" }));
    expect(await screen.findByText("1 pending route overlaps this selection for the same login.")).toBeInTheDocument();
    expect(db.rpc).toHaveBeenCalledWith("readymode_preview_route", {
      p_login: "sample", p_agent_id: "agent-1", p_states: ["WI"], p_campaigns: ["Veterans-C", "Veterans-D"],
    });
    expect(db.rpc.mock.calls.some(([name]) => name === "readymode_queue_command")).toBe(false);
    await user.click(screen.getByRole("checkbox", { name: "Illinois" }));
    expect(screen.queryByText(/pending route overlaps/)).not.toBeInTheDocument();
  });

  it("filters existing work and prepares an activity check for a signed-in login", async () => {
    db.rpc.mockImplementation(() => Promise.resolve({
      data: {
        ...initialBoard,
        commands: [
          { id: "1", kind: "create_login", login: "route-sample", states: [], campaigns: [], status: "pending" },
          { id: "2", kind: "check_activity", login: "activity-sample", states: [], campaigns: [], status: "pending" },
        ],
      },
      error: null,
    }));
    const user = userEvent.setup();
    openCommands();
    expect(await screen.findByText(/activity-sample/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Command status"), "vendor");
    expect(screen.getByText(/route-sample/)).toBeInTheDocument();
    expect(screen.queryByText(/activity-sample/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check next dial for unlinked-sample" }));
    expect(screen.getByLabelText("Action")).toHaveValue("check_activity");
    expect(screen.getByLabelText("Readymode login")).toHaveValue("unlinked-sample");
    expect(db.rpc.mock.calls.some(([name]) => name === "readymode_queue_command")).toBe(false);
  });
});
