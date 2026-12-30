import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EthosContractCheck } from "@/components/dashboard/EthosContractCheck";
import { parseEthosContractCheck, sheetLine } from "@/lib/ethosContractCheck";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));

const recent = new Date(Date.now() - 12 * 60_000).toISOString();
function payload(overrides: Record<string, unknown> = {}) {
  return {
    asOf: new Date().toISOString(),
    sheet: { lastOkAt: recent, lastTryAt: recent, lastError: null, newAgents: 39, needsReparenting: 58 },
    agents: [
      { agentId: "a1", name: "Dana Example", state: "missing", matchedBy: null, sheetTab: null, sheetRow: null, npn: null,
        inEthosHierarchy: false, deals60d: 8, ethosDeals60d: 6, lastDealOn: "2026-12-08", manager: "Sam Example" },
      { agentId: "a2", name: "Meg Example", state: "needs_reparenting", matchedBy: "npn", sheetTab: "needs_reparenting", sheetRow: 27,
        npn: "22347979", inEthosHierarchy: false, deals60d: 14, ethosDeals60d: 13, lastDealOn: "2026-11-27", manager: null },
      { agentId: "a3", name: "Ed Example", state: "submitted", matchedBy: "npn", sheetTab: "new_agents", sheetRow: 7,
        npn: "22051282", inEthosHierarchy: false, deals60d: 46, ethosDeals60d: 31, lastDealOn: "2026-12-08", manager: null },
      { agentId: "a4", name: "Nia Example", state: "not_sent", matchedBy: "name", sheetTab: "new_agents", sheetRow: 40,
        npn: "1", inEthosHierarchy: false, deals60d: 1, ethosDeals60d: 1, lastDealOn: "2026-12-07", manager: null },
      { agentId: "a5", name: "Jo Example", state: "missing", matchedBy: null, sheetTab: null, sheetRow: null, npn: null,
        inEthosHierarchy: false, deals60d: 3, ethosDeals60d: 3, lastDealOn: "2026-12-04", manager: "Ed Example",
        waiver: "Unlicensed, selling through the queue cell." },
    ],
    ...overrides,
  };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><EthosContractCheck /></QueryClientProvider>);
}

beforeEach(() => {
  api.rpc.mockReset().mockResolvedValue({ data: payload(), error: null });
});

describe("owner Ethos contracts card", () => {
  it("leads with sellers who have no Ethos contract on the sheet and how fresh the read is", async () => {
    mount();
    expect(await screen.findByText("2 of 5 agents who sold in the last 90 days have no Ethos contract on the sheet.")).toBeVisible();
    expect(screen.getByText("MGN's Ethos sheet read 12 minutes ago: 39 on New Agents, 58 on Needs Reparenting.")).toBeVisible();
    expect(screen.getByText("No contract on the sheet").nextElementSibling).toHaveTextContent("2");
    expect(api.rpc).toHaveBeenCalledWith("owner_ethos_contract_check");
  });

  it("flags each seller with the detail needed to fix it, and hides submitted agents until asked", async () => {
    mount();
    const dana = (await screen.findByText("Dana Example")).closest("li")!;
    expect(within(dana).getByText("No Ethos contract on the sheet")).toBeVisible();
    expect(within(dana).getByText("8 deals in 60 days (6 Ethos) · last 2026-12-08 · under Sam Example · no NPN on file")).toBeVisible();
    const nia = screen.getByText("Nia Example").closest("li")!;
    expect(within(nia).getByText("Matched on name only: check the NPN on the sheet.")).toBeVisible();
    expect(screen.getByText("Meg Example")).toBeVisible();
    const jo = screen.getByText("Jo Example").closest("li")!;
    expect(within(jo).getByText("Waived for now")).toBeVisible();
    expect(within(jo).getByText("Unlicensed, selling through the queue cell.")).toBeVisible();
    expect(screen.getByText("Waived for now", { selector: "dt" }).nextElementSibling).toHaveTextContent("1");
    expect(screen.queryByText("Ed Example")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5 sellers" }));
    expect(screen.getByText("Ed Example")).toBeVisible();
  });

  it("says so when every seller is covered", async () => {
    api.rpc.mockResolvedValue({ data: payload({ agents: payload().agents.filter((a) => a.state === "submitted") }), error: null });
    mount();
    expect(await screen.findByText("All 1 agents who sold in the last 90 days have their Ethos contract on the sheet.")).toBeVisible();
  });

  it("shows a failed read as an error, never as zero", async () => {
    api.rpc.mockResolvedValue({ data: null, error: { message: "not allowed" } });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("The Ethos contract check could not load: not allowed");
  });
});

describe("ethos contract check parsing", () => {
  it("refuses an unknown state", () => {
    expect(() => parseEthosContractCheck({ sheet: {}, agents: [{ agentId: "x", state: "maybe" }] })).toThrow();
  });
  it("marks a stale or never-read sheet", () => {
    expect(sheetLine({ lastOkAt: null, lastTryAt: null, lastError: null, newAgents: 0, needsReparenting: 0 }).stale).toBe(true);
    const old = new Date(Date.now() - 8 * 3_600_000).toISOString();
    expect(sheetLine({ lastOkAt: old, lastTryAt: old, lastError: null, newAgents: 1, needsReparenting: 1 }).stale).toBe(true);
  });
});
