import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { HireReturnFilter, useHireReturnFilter } from "@/components/dashboard/HireReturnFilter";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

describe("Hire return plans", () => {
  it("loads the whole cohort on demand in bounded batches and keeps unreturned IDs out of the unconfirmed list", async () => {
    const ids = Array.from({ length: 64 }, (_, i) => "hire-" + i);
    let fail = true;
    rpc.mockImplementation((_name, { p_agent_ids }) => ({
      abortSignal: async () => {
        if (fail) return { error: new Error("Offline") };
        return { data: Object.fromEntries(p_agent_ids.filter((id: string) => id !== "hire-7").map((id: string) =>
          [id, { plan: id === "hire-63" ? "not_returning" : id === "hire-8" ? "undecided" : "unconfirmed", note: "", recorded_at: "2026-12-04T18:00:00Z" }])), error: null };
      },
    }));
    function Roster() {
      const filter = useHireReturnFilter("owner", ids);
      const matching = ids.filter(filter.includes);
      return <><HireReturnFilter filter={filter} count={matching.length} />
        <ul>{matching.slice(0, 3).map((id) => <li key={id}>{id}</li>)}</ul></>;
    }
    render(<QueryClientProvider client={new QueryClient()}><Roster /></QueryClientProvider>);
    expect(rpc).not.toHaveBeenCalled();
    const select = screen.getByLabelText("Return plan");
    fireEvent.change(select, { target: { value: "not_returning" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Return plans unavailable");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("hire-63")).toBeVisible();
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1);
    expect(rpc.mock.calls.every(([, args]) => args.p_agent_ids.length <= 60)).toBe(true);
    fireEvent.change(select, { target: { value: "unconfirmed" } });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("62 hires"));
  });
});
