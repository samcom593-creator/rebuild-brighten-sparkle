// Sold on the Galaxy Dialer, deal not posted (Sam 12-10: Izayah sold, kept dialing, never posted). The panel opens the
// deal form for the Sold just tapped, lists earlier Sold calls the server still holds without a deal, and a row leaves
// only when the deal is saved or the agent says it was not a sale.
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  rpc: vi.fn(),
  dialogs: [] as Array<{ title?: string; autoOpen?: boolean; initialClient?: unknown; initialDeal?: unknown; onOpenChange?: (open: boolean, how: { saved: boolean }) => void }>,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: fx.rpc } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/components/deals/SubmitDealDialog", () => ({
  SubmitDealDialog: (props: { trigger?: ReactNode; title?: string; autoOpen?: boolean; initialClient?: unknown; initialDeal?: unknown; onOpenChange?: (open: boolean, how: { saved: boolean }) => void }) => {
    fx.dialogs.push(props);
    return <>{props.trigger}</>;
  },
}));

import { DialerSoldDeals } from "@/components/dialer/DialerSoldDeals";
import type { SoldLead } from "@/lib/galaxyDialer";

const DANIEL_ROW = { id: "1055", first_name: "DANIEL", last_name: "ROGERS", phone10: "4145550127", state: "WI", campaign: "GXWIGEN", sold_at: "2026-12-10T23:54:27Z", date_of_birth: null, lead_type: "General-A" };

function renderPanel(props: Partial<Parameters<typeof DialerSoldDeals>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onDone = vi.fn();
  const onAutoOpened = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <DialerSoldDeals fresh={[]} autoOpenKey={null} onAutoOpened={onAutoOpened} onDone={onDone} compact={false} {...props} />
    </QueryClientProvider>,
  );
  return { onDone, onAutoOpened };
}
const lastDialogFor = (title: string) => [...fx.dialogs].reverse().find((d) => d.title === title)!;

beforeEach(() => {
  fx.dialogs.length = 0;
  fx.rpc.mockReset();
});

describe("Sold on the dialer, deal not posted", () => {
  it("lists an earlier Sold the server holds, prefilled for the deal form, with Not a sale", async () => {
    fx.rpc.mockImplementation(async (fn: string) => (fn === "galaxy_my_unposted_dialer_sales" ? { data: [DANIEL_ROW], error: null } : { data: { ok: true }, error: null }));
    renderPanel();
    expect(await screen.findByText("Sold: Daniel Rogers · Wisconsin")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Post the deal/ })).toBeInTheDocument();
    const d = lastDialogFor("Post the deal for Daniel");
    expect(d.autoOpen).toBe(false);
    expect(d.initialClient).toEqual({ firstName: "Daniel", lastName: "Rogers", phone: "(414) 555-0127", dob: "" });
    expect(d.initialDeal).toEqual({ leadSource: null });

    fireEvent.click(screen.getByRole("button", { name: "Not a sale" }));
    await waitFor(() => expect(fx.rpc).toHaveBeenCalledWith("galaxy_dismiss_dialer_sale", { p_id: 1055, p_reason: "not_a_sale" }));
    await waitFor(() => expect(screen.queryByText("Sold: Daniel Rogers · Wisconsin")).toBeNull());
  });

  it("opens the form for the Sold just tapped, and keeps the row until the deal is saved", async () => {
    fx.rpc.mockImplementation(async (fn: string) => (fn === "galaxy_my_unposted_dialer_sales" ? { data: [], error: null } : { data: { ok: true }, error: null }));
    const fresh: SoldLead = { key: "6025550100", firstName: "Joe", lastName: "Hall", phone: "(602) 555-0100", dob: "1950-01-02", leadSource: "Veteran", state: "AZ", callLogId: null, soldAt: 1 };
    const { onDone, onAutoOpened } = renderPanel({ fresh: [fresh], autoOpenKey: fresh.key });
    expect(await screen.findByText("Sold: Joe Hall · Arizona")).toBeInTheDocument();
    const d = lastDialogFor("Post the deal for Joe");
    expect(d.autoOpen).toBe(true);
    expect(d.initialDeal).toEqual({ leadSource: "Veteran" });

    act(() => d.onOpenChange?.(true, { saved: false }));
    expect(onAutoOpened).toHaveBeenCalled();
    // Closed without posting: the row stays.
    act(() => lastDialogFor("Post the deal for Joe").onOpenChange?.(false, { saved: false }));
    expect(screen.getByText("Sold: Joe Hall · Arizona")).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    // Posted: the row goes.
    act(() => lastDialogFor("Post the deal for Joe").onOpenChange?.(true, { saved: false }));
    act(() => lastDialogFor("Post the deal for Joe").onOpenChange?.(false, { saved: true }));
    expect(onDone).toHaveBeenCalledWith("6025550100");
    await waitFor(() => expect(screen.queryByText("Sold: Joe Hall · Arizona")).toBeNull());
  });

  it("tells the server a posted Sold is done, so a changed name or number does not bring it back", async () => {
    fx.rpc.mockImplementation(async (fn: string) => (fn === "galaxy_my_unposted_dialer_sales" ? { data: [DANIEL_ROW], error: null } : { data: { ok: true }, error: null }));
    renderPanel();
    await screen.findByText("Sold: Daniel Rogers · Wisconsin");
    act(() => lastDialogFor("Post the deal for Daniel").onOpenChange?.(true, { saved: false }));
    act(() => lastDialogFor("Post the deal for Daniel").onOpenChange?.(false, { saved: true }));
    await waitFor(() => expect(fx.rpc).toHaveBeenCalledWith("galaxy_dismiss_dialer_sale", { p_id: 1055, p_reason: "posted" }));
  });

  it("draws nothing when every Sold has its deal", async () => {
    fx.rpc.mockResolvedValue({ data: [], error: null });
    renderPanel();
    await waitFor(() => expect(fx.rpc).toHaveBeenCalledWith("galaxy_my_unposted_dialer_sales"));
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByText(/Sold:/)).toBeNull();
  });
});
