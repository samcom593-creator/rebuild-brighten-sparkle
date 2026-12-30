import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LeadGapPanel, PremiumLeadRule } from "@/components/leads/LeadRouting";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/components/leads/galaxySeats", () => ({ ownerRpc: rpc }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: false }) }));

function mount(panel: React.ReactNode) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cache}>{panel}</QueryClientProvider>);
}

describe("Lead Manager routing", () => {
  beforeEach(() => { rpc.mockReset(); });

  it("explains remaining deals and sends explicit override and undo values", async () => {
    rpc.mockImplementation(async (_: string, args: { p_enabled: boolean | null }) => ({
      data: { minimum: 5, deals: 2, overridden: !!args.p_enabled, proven: !!args.p_enabled }, error: null,
    }));
    mount(<PremiumLeadRule userId="seller" />);
    expect(await screen.findByText(/3 to go/)).not.toBeNull();
    fireEvent.click(screen.getByText("Treat as proven"));
    fireEvent.click(await screen.findByText("Undo override"));
    expect(await screen.findByText(/3 to go/)).not.toBeNull();
    expect(rpc).toHaveBeenCalledWith("owner_lead_proof", { p_user: "seller", p_enabled: false });
  });

  it("asks the owner to check an unresolved login without offering an override", async () => {
    rpc.mockResolvedValue({ data: { unresolved: true }, error: null });
    mount(<PremiumLeadRule userId="unknown" />);
    expect((await screen.findByRole("status")).textContent).toContain("Packs stay unchanged");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("only offers the safe action and reads back the result", async () => {
    const row = { agent_id: "a", agent_name: "Fixture", stock: 3, callable: 1,
      reason: "Pack running low.", action: "Refill in their states", can_refill: true };
    const held = { ...row, agent_id: "b", agent_name: "Other", reason: "New leads are paused.",
      action: "Decide whether to resume access.", can_refill: false };
    rpc.mockResolvedValueOnce({ data: [row, held] }).mockResolvedValueOnce({ data: 22 }).mockResolvedValue({ data: [held] });
    mount(<LeadGapPanel />);
    const button = await screen.findByRole("button", { name: /Refill in their states for Fixture/ });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText("Fixture")).toBeNull());
    expect(rpc).toHaveBeenCalledWith("owner_refill_lead_gap", { p_agent: "a" });
    expect(screen.getByText(/Decide whether/)).not.toBeNull();
  });

  it.each([{ data: [] }, { error: { code: "42501" } }])("shows nothing on empty or denied reads", async (response) => {
    rpc.mockResolvedValue(response);
    const { container } = mount(<LeadGapPanel />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(container.childElementCount).toBe(0);
  });
});
