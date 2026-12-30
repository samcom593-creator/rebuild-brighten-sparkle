import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import TeamCallLog from "@/components/dashboard/TeamCallLog";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

describe("team call log", () => {
  it("keeps the note and call ID after a lost receipt and confirms a retried result in history", async () => {
    const rows: { id: string; agent_id: string; outcome: string; note: string; recorded_at: string }[] = [];
    let attempts = 0;
    rpc.mockImplementation((name, args) => {
      if (name === "team_dashboard_call_history") {
        return { abortSignal: () => Promise.resolve({ data: [...rows], error: null }) };
      }
      if (!rows.length) rows.push({ id: args.p_id, agent_id: args.p_agent_id, outcome: args.p_outcome,
        note: args.p_note, recorded_at: "2026-12-04T18:00:00Z" });
      if (++attempts === 1) return Promise.resolve({ error: new Error("Receipt unavailable") });
      return Promise.resolve({ data: rows[0], error: null });
    });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(<QueryClientProvider client={client}>
      <TeamCallLog agentId="person" name="Sample Hire" viewer="viewer" onClose={vi.fn()} />
    </QueryClientProvider>);
    expect(await screen.findByText("No calls logged yet.")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Save call" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Call outcome"), { target: { value: "left_voicemail" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: " Try tomorrow. " } });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Receipt unavailable");
    expect(screen.getByLabelText("Note (optional)")).toHaveValue(" Try tomorrow. ");
    fireEvent.click(submit);
    expect(await screen.findByText("Left voicemail saved.")).toBeInTheDocument();
    const recent = within(screen.getByRole("region", { name: "Recent calls" }));
    expect(recent.getByText("Try tomorrow.")).toBeInTheDocument();
    const calls = rpc.mock.calls.filter(([name]) => name === "log_team_dashboard_call");
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toEqual(calls[0][1]);
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["team-checkins", "viewer"] });
  });
});
