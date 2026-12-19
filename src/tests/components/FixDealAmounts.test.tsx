import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FixDealAmounts } from "@/components/deals/FixDealAmounts";
import { PREMIUM_VS_FACE_ERROR, premiumCoversFace } from "@/lib/dealAmounts";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: {
  rpc: mocks.rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.read }) }) }),
} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const typo = { id: "deal", version: 1, modal_premium: 20000, monthly_premium: 20000, face_amount: 20000, premium_mode: "monthly" };
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><FixDealAmounts dealId="deal" clientName="Client Example" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Fix premium or face amount" }));
}

describe("Fixing the amounts on a posted deal", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.read.mockResolvedValue({ data: typo }); });

  it("refuses the typo, then saves the corrected premium with the version it read", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true, annualPremium: 1024.2 } });
    show();
    const premium = await screen.findByLabelText("Monthly premium");
    expect(premium).toHaveValue("20000");
    expect(screen.getByText(PREMIUM_VS_FACE_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save the fix" })).toBeDisabled();
    fireEvent.change(premium, { target: { value: "$85.35" } });
    expect(screen.getByText("Counts as $1,024.20 a year.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save the fix" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("fix_my_deal_amounts", {
      p_deal_id: "deal", p_payment: 85.35, p_face: 20000, p_expected_version: 1,
    }));
    expect(await screen.findByRole("button", { name: "Fix premium or face amount" })).toBeInTheDocument();
  });

  it("keeps the form open and says why when the server refuses", async () => {
    mocks.rpc.mockResolvedValue({ error: new Error("The carrier already confirmed this policy. Ask Sam to fix it.") });
    show();
    fireEvent.change(await screen.findByLabelText("Monthly premium"), { target: { value: "85" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the fix" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The carrier already confirmed this policy");
    expect(screen.getByLabelText("Monthly premium")).toHaveValue("85");
  });

  it("flags only a month's premium as big as the payout", () => {
    expect(premiumCoversFace(240000, 20000)).toBe(true);
    expect(premiumCoversFace(3313.2, 10000)).toBe(false);
  });
});
