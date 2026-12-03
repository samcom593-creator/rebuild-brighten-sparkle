import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddPostedDealPartner, PendingSharedDeals } from "@/components/deals/PostedDealPartners";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), find: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: {
  rpc: mocks.rpc,
  from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: mocks.find }) }) }) }),
} }));
vi.mock("@/lib/invalidateOperationalTruth", () => ({ invalidateOperationalTruth: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

function show(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

describe("Posting a split on an existing deal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.find.mockResolvedValue({ data: null, error: null });
  });

  it("saves the writer's named partner and the exact agreed terms on the original deal", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "deal_split_partner_candidates" ? [{ agent_id: "partner", display_name: "Partner Example" }] : "original",
      error: null,
    }));
    show(<AddPostedDealPartner writerId="writer" dealId="original" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add split partner" }));
    fireEvent.change(screen.getByLabelText("Find split partner"), { target: { value: "Partner" } });
    fireEvent.click(await screen.findByRole("button", { name: "Partner Example" }));
    fireEvent.change(screen.getByLabelText("Your agreed production share (%)"), { target: { value: "65" } });
    fireEvent.click(screen.getByRole("button", { name: "Save split partner" }));
    await screen.findByText("Split saved. Waiting for the partner to post their share.");
    expect(mocks.rpc).toHaveBeenCalledWith("attach_posted_deal_partner", {
      p_deal_id: "original", p_partner_id: "partner", p_writer_share: 65, p_used_partner_portal: false,
    });
  });

  it("lets the invited partner post using only the original deal ID", async () => {
    const onPosted = vi.fn();
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "my_pending_shared_deals" ? [{ deal_id: "original", carrier_name: "Ethos", writer_name: "Writer Example", partner_percent: 35 }] : "original",
      error: null,
    }));
    show(<PendingSharedDeals userId="partner-login" onPosted={onPosted} />);
    fireEvent.click(await screen.findByRole("button", { name: "Post my share" }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledWith("post_my_shared_deal", { p_deal_id: "original" });
    expect(screen.queryByRole("button", { name: "Post my share" })).toBeNull();
  });

  it("keeps the invitation available after an unconfirmed or mismatched server receipt", async () => {
    const onPosted = vi.fn();
    mocks.rpc.mockImplementation(async (fn: string) => ({
      data: fn === "my_pending_shared_deals" ? [{ deal_id: "original", writer_name: "Writer Example", partner_percent: null }] : "different",
      error: null,
    }));
    show(<PendingSharedDeals userId="partner-login" onPosted={onPosted} />);
    fireEvent.click(await screen.findByRole("button", { name: "Post my share" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not confirm");
    expect(screen.getByRole("button", { name: "Post my share" })).toBeEnabled();
    expect(onPosted).not.toHaveBeenCalled();
  });
});
