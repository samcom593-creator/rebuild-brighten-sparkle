import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import ReadyModeIntegration from "@/pages/ReadyModeIntegration";

const db = vi.hoisted(() => ({
  responses: new Map<string, unknown>(),
  requests: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      let key = table;
      const chain = {
        select: (_columns: string, opts?: { head?: boolean; count?: string }) => {
          if (opts?.head && opts.count === "exact") key += ":aggregate";
          return chain;
        },
        in: () => chain,
        is: () => chain,
        gte: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => chain,
        then: (resolve: (data: unknown) => unknown) => {
          db.requests.push(key);
          return Promise.resolve(db.responses.get(key) ?? { data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  },
}));
vi.mock("@/components/calls/CallAudioPlayer", () => ({ CallAudioPlayer: () => null }));

function openReadyMode() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ReadyModeIntegration /></QueryClientProvider>);
}

describe("ReadyMode dashboard feeds", () => {
  it("shows the exact total from a head-only count and labels the list as a sample", async () => {
    db.requests = [];
    db.responses = new Map<string, unknown>([
      ["v_readymode_today:aggregate", { count: 1078, data: null, error: null }],
      ["v_readymode_today", { data: [{ id: "call-1", lead_first_name: "Sample" }], error: null }],
      ["readymode_dialer_calls", { data: [], count: 0, error: null }],
      ["v_readymode_ingest_health", { data: null, error: null }],
    ]);
    openReadyMode();
    const tab = await screen.findByRole("tab", { name: /today's calls 1078/i });
    expect(db.requests).toContain("v_readymode_today:aggregate");
    await userEvent.click(tab);
    expect(await screen.findByText("Showing 1 recent calls of 1078 today")).toBeInTheDocument();
    expect(await screen.findByText("Sample")).toBeInTheDocument();
  });

  it("keeps failed roster, mapping, call, and log reads distinct from verified empty feeds", async () => {
    const failed = { data: null, count: null, error: { message: "read unavailable" } };
    db.responses = new Map<string, unknown>([
      ["v_readymode_today", failed],
      ["v_readymode_today:aggregate", failed],
      ["v_dormant_dialer_seats", failed],
      ["readymode_dialer_calls", failed],
      ["readymode_sync_log", failed],
      ["v_readymode_ingest_health", { data: null, error: null }],
    ]);
    openReadyMode();
    expect(await screen.findByText("Agent mapping · Read failed")).toBeInTheDocument();
    expect(await screen.findByText("Sync history · Read failed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /seats/i }));
    const seats = screen.getByRole("tabpanel", { name: /seats/i });
    expect(await within(seats).findByText("Dialer seat roster · Read failed")).toBeInTheDocument();
    expect(within(seats).queryByText(/no terminated agents/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /today's calls unknown/i }));
    expect(await screen.findByText("Daily call total · Read failed")).toBeInTheDocument();
    expect(screen.getByText("Recent calls · Read failed")).toBeInTheDocument();
    expect(screen.queryByText("No calls synced today")).not.toBeInTheDocument();
  });
});
