import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProducerStock } from "@/components/ProducerStock";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/components/leads/galaxySeats", () => ({ ownerRpc: rpc }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: false }) }));

const seller = { agent_name: "One", agent_id: "a", last_deal: "2026-12-29", stock: 2498,
  floor: 3000, stocked: true, forced: null, window_days: 2, shortage: true, short_states: ["FL", "CA", "AZ"], blocked: false };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ProducerStock /></QueryClientProvider>);
}

describe("Lead stock by seller", () => {
  beforeEach(() => { rpc.mockReset(); });
  it("reads back manual changes and restores the deal rule", async () => {
    let forced: boolean | null = null;
    rpc.mockImplementation(async (name: string, args?: { p_enabled: boolean | null }) => {
      if (name === "owner_stock_set" && args) {
        forced = args.p_enabled;
        return { data: true };
      }
      return { data: [{ ...seller, forced, stocked: forced ?? true }] };
    });
    mount();
    fireEvent.click(await screen.findByText("Lead stock by seller"));
    expect(await screen.findByText(/deal on Dec 29, 2026/)).toBeTruthy();
    expect(screen.getByText("502 short · The pool has no more available leads in FL, CA, AZ")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unstock One" }));
    expect(await screen.findByText("Not stocked by owner")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stock One" }));
    expect(await screen.findByText("Stocked by owner")).toBeTruthy();
    fireEvent.click(screen.getByText("Use deal rule"));
    expect(await screen.findByText(/deal on Dec 29/)).toBeTruthy();
    for (const enabled of [false, true, null]) {
      expect(rpc).toHaveBeenCalledWith("owner_stock_set", { p_agent: "a", p_enabled: enabled });
    }
  });

  it("keeps the confirmed value after signal loss and searches beyond the first page", async () => {
    const rows = Array.from({ length: 12 }, (_, n) => ({ ...seller, agent_name: "Seller " + n, agent_id: String(n) }));
    rpc.mockImplementation(async (name: string) => name === "owner_stock_set" ? { error: { message: "offline" } } : { data: rows });
    mount();
    fireEvent.click(await screen.findByText("Lead stock by seller"));
    fireEvent.change(await screen.findByLabelText("Find a seller"), { target: { value: "Seller 11" } });
    fireEvent.click(screen.getByRole("button", { name: "Unstock Seller 11" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Stocked · deal on/)).toBeTruthy();
  });

  it("does not render private controls for staff", async () => {
    rpc.mockResolvedValue({ error: { code: "42501" } });
    const { container } = mount();
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(container.childElementCount).toBe(0);
  });
});
