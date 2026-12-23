import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { create } from "zustand";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), admin: false }));
const useStore = create<{ commandPaletteOpen: boolean; setCommandPaletteOpen: (open: boolean) => void }>((set) => ({
  commandPaletteOpen: true, setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
}));
vi.mock("@/shared/store/uiStore", () => ({ useUIStore: (selector: Parameters<typeof useStore>[0]) => useStore(selector) }));
vi.mock("@/hooks/useCanReviewTeamRecordings", () => ({ useCanReviewTeamRecordings: () => false }));
vi.mock("@/hooks/useSoldCallKeys", () => ({ useCanViewSoldCalls: () => ({ canView: false, ready: true }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "aisha", email: "agent@example.test" }, isAdmin: mocks.admin, isAgent: true, isManager: false, hasAgentRecord: true, isLoading: false, effectiveMode: "agent" }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: false, effectiveRole: "agent" }) }));
vi.mock("@/stores/agentProfileDrawer", () => ({ useAgentProfileDrawer: (selector: (s: { openAgent: () => void }) => unknown) => selector({ openAgent: vi.fn() }) }));
import { CommandPalette } from "@/components/command/CommandPalette";

const card = {
  phone10: "7576428708",
  lead: { city: "Norfolk", state: "VA", zip: "23503", date_of_birth: "1958-02-03", email: "rob@example.test" },
  history: { calls: 3, last_result: "No answer", dnc_at: null, sold_at: null },
  galaxy: { calls: 0 },
  profile: { talks: 1, budget: "$60 a month", notes: [{ at: "2026-12-10T18:00:00Z", text: "Wants coverage for his wife too." }] },
};
function mount() { render(<MemoryRouter><CommandPalette /></MemoryRouter>); }
function type(value: string) { fireEvent.change(screen.getByRole("combobox"), { target: { value } }); }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mocks.rpc.mockReset(); mocks.admin = false;
  useStore.setState({ commandPaletteOpen: true });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Lead lookup by phone in search", () => {
  it("lets a plain agent paste a lead's number and opens the lead card at once", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, phone10: "7576428708", name: "Rob Kaneiss", card }, error: null });
    mount();
    expect(screen.getByRole("combobox").getAttribute("placeholder")).toContain("lead's phone number");
    type("+1 (757) 642-8708");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(mocks.rpc).toHaveBeenCalledWith("galaxy_lead_card_lookup", { p_phone: "7576428708" });
    expect(await screen.findByRole("heading", { name: "Rob Kaneiss" })).toBeTruthy();
    expect(screen.getByText("Wants coverage for his wife too.")).toBeTruthy();
    expect(screen.getByText("rob@example.test")).toBeTruthy();
    // No call count or last result on the card (Sam 12-10, 12-19).
    expect(screen.queryByText(/No answer/)).toBeNull();
    expect(useStore.getState().commandPaletteOpen).toBe(false);
  });

  it("says plainly when the number is not one of theirs", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, reason: "none" }, error: null });
    mount(); type("2025550143");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(await screen.findByText(/No lead of yours has called from/)).toBeTruthy();
    expect(useStore.getState().commandPaletteOpen).toBe(true);
  });

  it("does not look up partial numbers", async () => {
    mount(); type("757642");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(mocks.rpc).not.toHaveBeenCalledWith("galaxy_lead_card_lookup", expect.anything());
  });

  it("warns on a do-not-call number", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, phone10: "7576428708", name: "Rob Kaneiss", card: { ...card, history: { calls: 1, dnc_at: "2026-12-01T00:00:00Z", last_result: "Do Not Call" } } }, error: null });
    mount(); type("7576428708");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect((await screen.findByRole("alert")).textContent).toContain("Do not call");
  });
});
