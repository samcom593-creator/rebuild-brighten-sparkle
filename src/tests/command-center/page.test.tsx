/**
 * Command Center page (MP-319 rung 3): the sample screen renders from planted
 * data without a database call, a row older than 20 minutes says so in the
 * header, and a failed read is a retry button, never a broken screen.
 */
import { render, screen } from "@testing-library/react";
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
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <CommandCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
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
});
