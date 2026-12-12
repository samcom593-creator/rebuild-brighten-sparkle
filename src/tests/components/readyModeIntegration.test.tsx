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
    expect(screen.getByRole("tab", { name: "Today's calls" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("1,078 calls today")).toBeVisible();
    expect(db.requests).toContain("v_readymode_today:aggregate");
    expect(screen.getByLabelText("Search the latest 1 call")).toBeVisible();
    expect(db.requests).not.toContain("system_settings");
    expect(db.requests).not.toContain("v_dormant_dialer_seats");
    expect(await screen.findByText("Sample")).toBeInTheDocument();
  });

  it("searches the entire recent sample and limits the initial call list", async () => {
    const rows = Array.from({ length: 22 }, (_, i) => ({
      id: String(i), lead_first_name: `Caller ${i}`, lead_phone: i === 21 ? "+14805550199" : null,
    }));
    db.responses = new Map<string, unknown>([
      ["v_readymode_today:aggregate", { count: 845, data: null, error: null }],
      ["v_readymode_today", { data: rows, error: null }],
    ]);
    openReadyMode();
    const search = await screen.findByRole("searchbox", { name: "Search the latest 22 calls" });
    expect(screen.queryByText("Caller 21")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more calls" }));
    expect(screen.getByText("Caller 21")).toBeVisible();
    await userEvent.type(search, "(480) 555-0199");
    expect(screen.getByText("1 matching call")).toBeVisible();
    expect(screen.queryByText("Caller 0")).not.toBeInTheDocument();
    await userEvent.type(search, "x");
    expect(screen.getByText("No matching calls")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Caller 0")).toBeVisible();
  });

  it("labels connection options and preserves a draft until it is discarded or reverted", async () => {
    db.responses = new Map<string, unknown>([
      ["system_settings", { data: [{ key: "readymode_sync_enabled", value: "true" }], error: null }],
    ]);
    openReadyMode();
    await userEvent.click(screen.getByRole("tab", { name: "Settings" }));
    const sync = await screen.findByLabelText("Call sync", { selector: "select" });
    expect(sync).toHaveValue("true");
    await userEvent.selectOptions(sync, "false");
    await userEvent.click(screen.getByRole("tab", { name: "Agents" }));
    await userEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByLabelText("Call sync", { selector: "select" })).toHaveValue("false");
    await userEvent.selectOptions(screen.getByLabelText("Call sync", { selector: "select" }), "true");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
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
    await userEvent.click(screen.getByRole("tab", { name: "Agents" }));
    expect(await screen.findByText("Agent mapping · Read failed")).toBeInTheDocument();
    expect(await screen.findByText("Sync history · Read failed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /seats/i }));
    const seats = screen.getByRole("tabpanel", { name: /seats/i });
    expect(await within(seats).findByText("Dialer seat roster · Read failed")).toBeInTheDocument();
    expect(within(seats).queryByText(/no terminated agents/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /today's calls/i }));
    expect(await screen.findByText("Daily call total · Read failed")).toBeInTheDocument();
    expect(screen.getByText("Recent calls · Read failed")).toBeInTheDocument();
    expect(screen.queryByText("No calls synced today")).not.toBeInTheDocument();
  });
});
