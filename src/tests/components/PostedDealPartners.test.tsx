import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddPostedDealPartner, PendingSharedDeals, SharedDealDetails } from "@/components/deals/PostedDealPartners";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: mocks.rpc } }));
vi.mock("@/hooks/useConfirm", () => ({ useConfirm: () => mocks.confirm }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

function show(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>);
}

const claim = {
  deal_id: "original", viewer_role: "writer", writer_name: "Writer Example", partner_name: "Partner Example",
  partner_agent_id: "partner", partner_initiated: true, partner_posted_at: "2026-12-03T10:00:00Z",
  partner_proposed_share_percent: 39.99, writer_share_percent: null, client_name: null, policy_number: null,
};

describe("Posting a split on an existing deal", () => {
  beforeEach(() => {
    vi.clearAllMocks();

  });

  it("saves the writer's named partner and the exact agreed terms on the original deal", async () => {
    let stored = false;
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "posted_deal_split") return { data: stored ? [{ ...claim, partner_initiated: false, partner_posted_at: null, writer_share_percent: 65 }] : [] };
      if (fn === "deal_split_partner_candidates") return { data: [{ agent_id: "partner", display_name: "Partner Example" }] };
      stored = true;
      return { data: "original" };
    });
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

  it("requires a successful writer confirmation, then reads the exact shares back", async () => {
    let confirmed: number | null = null;
    let refuse = true;
    mocks.rpc.mockImplementation(async (fn, args) => {
      if (fn === "posted_deal_split") return { data: [{ ...claim, used_partner_portal: true, writer_share_percent: confirmed }] };
      if (refuse) return { error: new Error("Agreement needs review") };
      confirmed = args.p_writer_share;
      return { data: "original" };
    });
    show(<AddPostedDealPartner writerId="writer" dealId="original" />);
    expect(await screen.findByLabelText("Your production share (%)")).toHaveValue(60.01);
    expect(screen.getByText(/proposed 39.99%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm split" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Agreement needs review");
    expect(screen.getByText("Production split pending")).toBeInTheDocument();
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Confirm split" }));
    expect(await screen.findByText("You 60.01% · Partner Example 39.99%")).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith("attach_posted_deal_partner", {
      p_deal_id: "original", p_partner_id: "partner", p_writer_share: 60.01, p_used_partner_portal: true,
    });
    expect(screen.queryByRole("button", { name: "Confirm split" })).toBeNull();
  });

  it("cancels or removes a pending claim only on the writer's confirmed, acknowledged action", async () => {
    let removed = false;
    let refuse = true;
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    mocks.rpc.mockImplementation(async fn => {
      if (fn === "posted_deal_split") return { data: removed ? [] : [claim] };
      if (refuse) return { error: new Error("Claim changed") };
      removed = true;
      return { data: "original" };
    });
    show(<AddPostedDealPartner writerId="writer" dealId="original" />);
    const remove = await screen.findByRole("button", { name: "This agent was not on this sale" });
    fireEvent.click(remove);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).not.toHaveBeenCalledWith("remove_partner_claim", expect.anything());
    fireEvent.click(remove);
    expect(await screen.findByRole("alert")).toHaveTextContent("Claim changed");
    refuse = false;
    fireEvent.click(remove);
    expect(await screen.findByRole("button", { name: "Add split partner" })).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith("remove_partner_claim", { p_deal_id: "original" });
  });

  it.each([
    { share: null, insured: null, number: null, expected: "pending until Writer Example confirms" },
    { share: 60.01, insured: "Synthetic Client", number: "ABC789", expected: "39.99%" },
  ])("shows only the partner's returned policy details and credit ($expected)", async ({ share, insured, number, expected }) => {
    mocks.rpc.mockResolvedValue({ data: [{ ...claim, viewer_role: "partner", writer_share_percent: share, client_name: insured, policy_number: number }] });
    show(<SharedDealDetails dealId="original" viewerId="partner" status="Active" />);
    await screen.findByText("Shared with Writer Example");
    expect(screen.getByText("Your share: " + expected)).toBeInTheDocument();
    expect(screen.getByText("Recorded book status: Active")).toBeInTheDocument();
    if (insured) expect(screen.getByText("Insured: " + insured)).toBeInTheDocument();
    else expect(screen.queryByText(/Insured:/)).toBeNull();
    if (number) expect(screen.getByText("Policy number: " + number)).toBeInTheDocument();
    else expect(screen.queryByText(/Policy number:/)).toBeNull();
  });

  it("lets the writer set the split or remove an agent Galaxy shared the deal with automatically", async () => {
    let writerShare = 50;
    let automatic = true;
    mocks.rpc.mockImplementation(async (fn, args) => {
      if (fn === "posted_deal_split") {
        return { data: [{ ...claim, partner_proposed_share_percent: null, writer_share_percent: writerShare, auto_shared: automatic, matched_on: "policy number, date of birth" }] };
      }
      writerShare = args.p_writer_share;
      automatic = false;
      return { data: "original" };
    });
    show(<AddPostedDealPartner writerId="writer" dealId="original" />);
    expect(await screen.findByText("You 50% · Partner Example 50%")).toBeInTheDocument();
    expect(screen.getByText(/matched yours on policy number, date of birth/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "This agent was not on this sale" })).toBeInTheDocument();
    const share = screen.getByLabelText("Your production share (%)");
    expect(share).toHaveValue(50);
    fireEvent.change(share, { target: { value: "70" } });
    fireEvent.click(screen.getByRole("button", { name: "Save split" }));
    expect(await screen.findByText("You 70% · Partner Example 30%")).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith("attach_posted_deal_partner", {
      p_deal_id: "original", p_partner_id: "partner", p_writer_share: 70, p_used_partner_portal: false,
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save split" })).toBeNull());
    expect(screen.queryByRole("button", { name: "This agent was not on this sale" })).toBeNull();
  });

  it("tells the partner when Galaxy matched their post and who can adjust the split", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ ...claim, viewer_role: "partner", writer_share_percent: 50, auto_shared: true, client_name: "Synthetic Client", policy_number: "ABC789" }] });
    show(<SharedDealDetails dealId="original" viewerId="partner" status="Active" />);
    expect(await screen.findByText("Your share: 50%")).toBeInTheDocument();
    expect(screen.getByText("Galaxy matched your post to this deal. Writer Example can adjust the split.")).toBeInTheDocument();
  });

  it("lets the invited partner post using only the original deal ID", async () => {
    const onPosted = vi.fn();
    let posted = false;
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "my_pending_shared_deals") return { data: posted ? [] : [{ deal_id: "original", carrier_name: "Ethos", writer_name: "Writer Example", partner_percent: 35 }] };
      posted = true;
      return { data: "original" };
    });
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
