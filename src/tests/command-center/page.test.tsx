/**
 * Command Center page (MP-319 rung 3): the sample screen renders from planted
 * data without a database call, a row older than 20 minutes says so in the
 * header, and a failed read is a retry button, never a broken screen.
 */
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";
import { demoRow } from "@/lib/command-center/demoData";
import CommandCenterPage from "@/pages/command-center/CommandCenterPage";

type RpcFn = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;
const rpc = vi.mocked(supabase.rpc as unknown as RpcFn);

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function renderPage(entry = "/dashboard/command-center") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <CommandCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  rpc.mockReset();
});

describe("CommandCenterPage", () => {
  it("renders the sample screen from planted data without a database call", async () => {
    renderPage("/dashboard/command-center?demo=1");
    expect(await screen.findByText("Summit Command Center")).toBeInTheDocument();
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    expect(screen.getByText("Media agency: grade version 17")).toBeInTheDocument();
    expect(screen.getAllByText("Working")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Working now/ })).toHaveTextContent("2");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says a row older than 20 minutes is not updating", async () => {
    rpc.mockResolvedValue({ data: { ...demoRow, updated_at: hoursAgo(2) }, error: null });
    renderPage();
    expect(await screen.findByText("Not updating: last update 2 h ago")).toBeInTheDocument();
  });

  it("shows a retry button when the read fails", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("no row") });
    renderPage();
    expect(await screen.findByText("Could not load. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("tells a viewer with no row so, instead of loading forever", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { container } = renderPage();
    expect(await screen.findByText("No command center is set up for this account yet.")).toBeInTheDocument();
    expect(container.querySelector("[aria-busy]")).toBeNull();
  });

  it("draws a row that has not been published yet, under its own name", async () => {
    rpc.mockResolvedValue({ data: { ...demoRow, brand: { platformName: "Summit Agency" }, payload: {} }, error: null });
    renderPage();
    expect(await screen.findByText("Summit Agency Command Center")).toBeInTheDocument();
    expect(screen.getByText("Nothing running.")).toBeInTheDocument();
  });

  it("makes a tile a button only when its section is on the page", async () => {
    rpc.mockResolvedValue({ data: { ...demoRow, modules: ["agents"] }, error: null });
    renderPage();
    expect(await screen.findByRole("button", { name: /Stuck/ })).toBeInTheDocument();
    expect(screen.getByText("Shipped today")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Shipped today/ })).toBeNull();
  });

  it("keeps the last good screen when a background refresh fails", async () => {
    rpc.mockResolvedValueOnce({ data: demoRow, error: null });
    rpc.mockResolvedValue({ data: null, error: new Error("offline") });
    const { client } = renderPage();
    expect(await screen.findByText("Summit Command Center")).toBeInTheDocument();
    await act(async () => {
      await client.refetchQueries();
    });
    expect(client.getQueryCache().getAll()[0].state.status).toBe("error");
    expect(screen.getByText("Summit Command Center")).toBeInTheDocument();
    expect(screen.queryByText("Could not load. Try again.")).toBeNull();
  });
});
