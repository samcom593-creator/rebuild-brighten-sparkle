import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CarrierCoverage } from "@/components/dashboard/CarrierCoverage";
import { coveragePayload } from "@/tests/lib/carrierCoverage.fixture";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><CarrierCoverage /></QueryClientProvider>);
}

beforeEach(() => {
  api.rpc.mockReset().mockResolvedValue({ data: coveragePayload(), error: null });
});

describe("owner carrier records card", () => {
  it("leads with how many posted deals the carriers do not list and how fresh each read is", async () => {
    mount();
    expect(await screen.findByText("89 of 191 Ethos and Combined deals posted in the last 60 days are not in the carrier's records: $140,329 a year.")).toBeVisible();
    expect(screen.getByText("Combined last read 15 days ago")).toBeVisible();
    expect(screen.getByText("Ethos read 12 minutes ago")).toBeVisible();
    expect(screen.getByText("Down 3 since 2026-12-07 (92 to 89).")).toBeVisible();
    expect(screen.getByText("14 deals matched to the carrier on client details. 9 policy numbers corrected; 5 left as typed.")).toBeVisible();
    expect(screen.queryByText(/Ayro/)).toBeNull();
    expect(screen.getByText("Filed under another agent's code").nextElementSibling).toHaveTextContent("45");
    expect(api.rpc).toHaveBeenCalledWith("owner_carrier_coverage", { p_days: 60 });
  });

  it("lists each agent with the reason and opens their deals", async () => {
    mount();
    const jordan = (await screen.findByText("Jordan Example")).closest("li")!;
    expect(within(jordan).getByText("21 not found · $30,033 a year · 36 filed under Mike Example, Sam Example")).toBeVisible();
    expect(within(jordan).getByText("Most common: No writing code")).toBeVisible();
    const mia = screen.getByText("Mia Example").closest("li")!;
    expect(within(mia).getByText("Policy tab empty")).toBeVisible();
    fireEvent.click(within(jordan).getByRole("button", { name: "Show deals not found for Jordan Example" }));
    const deals = screen.getByRole("list", { name: "Deals not found for Jordan Example" });
    expect(within(deals).getByText(/Bev Example · Ethos · Ta109418552/)).toBeVisible();
    expect(within(deals).getByText(/Carrier has this sale under Mike Example's code as TA1094185552\./)).toBeVisible();
  });

  it("shows deals counted twice and says so plainly when the read fails", async () => {
    mount();
    expect(await screen.findByText("1 deal counted twice in production: $1,925 extra premium")).toBeInTheDocument();
    api.rpc.mockResolvedValue({ data: null, error: { message: "not allowed" } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><CarrierCoverage /></QueryClientProvider>);
    expect(await screen.findByRole("alert")).toHaveTextContent("The carrier records list could not load: not allowed");
  });
});
