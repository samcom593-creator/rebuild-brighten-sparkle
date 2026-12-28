import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { DealProof } from "@/components/leads/DealProof";
import { whyLine } from "@/lib/dealProof";

const agent = (o: Record<string, unknown>) => ({ agent_id: "a", name: "x", deals: 0, on_record: 0, talked: 0, no_proof: 0, waiting: 0, no_proof_ap: 0, posted_ap: 0, ...o });
const deal = (o: Record<string, unknown>) => ({
  deal_id: "d", agent_id: "a", client: "Pat Doe", carrier: "Ethos", policy_number: "E123", posted_on: "2026-12-01",
  annual_premium: 1200, proof: "none", why: "not_listed", lead_origin: "outside", talk_seconds: 0, ...o,
});
const PAYLOAD = {
  days: 30,
  unmatched_dialer_sales: [{ seat: "Fixture seat", calls: 2 }],
  totals: { deals: 148, on_record: 78, talked: 6, no_proof: 64, waiting: 2, no_proof_ap: 100082, posted_ap: 223000 },
  agents: [
    agent({ agent_id: "a-jon", name: "Jontay", deals: 46, on_record: 25, no_proof: 21, no_proof_ap: 31679 }),
    agent({ agent_id: "a-meja", name: "Meja", deals: 3, talked: 2, no_proof: 1, no_proof_ap: 506 }),
    agent({ agent_id: "a-zach", name: "Zach", deals: 2, on_record: 2 }),
  ],
  deals: [
    deal({ deal_id: "d1", agent_id: "a-jon" }),
    deal({ deal_id: "d2", agent_id: "a-jon", client: null, carrier: "Newbridge", why: "no_feed", lead_origin: "pack", policy_number: null, annual_premium: null }),
    deal({ deal_id: "d3", agent_id: "a-meja", proof: "call", why: "no_writing_code", lead_origin: "ours", talk_seconds: 1500 }),
  ],
};
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DealProof /></QueryClientProvider>,
);

describe("DealProof", () => {
  beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: PAYLOAD, error: null }); });

  it("says how much of what was posted is on a carrier's record and how much has no proof", async () => {
    show();
    expect(await screen.findByText("Jontay")).toBeInTheDocument();
    expect(screen.getByText("Fixture seat · 2")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("owner_deal_proof", { p_days: 30 });
    expect(screen.getByText(/78 of 148 posted deals are on a\s+carrier's record, 2 are too new to judge/)).toBeInTheDocument();
    expect(screen.getByTestId("no-proof-summary")).toHaveTextContent("64 posted deals worth $100,082 a year have unverified writing or sale details");
    expect(screen.getByText("46 posted, 25 on a carrier's record")).toBeInTheDocument();
    expect(screen.getByText("21 with no proof ($31,679)")).toBeInTheDocument();
    expect(screen.getByText("2 with a call only")).toBeInTheDocument();
  });

  it("lists only agents with something unproven, and opens their deals with the reason in words", async () => {
    show();
    await screen.findByText("Jontay");
    expect(screen.getAllByTestId("proof-row")).toHaveLength(2);
    expect(screen.queryByText("Zach")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the 2" }));
    const rows = screen.getAllByTestId("proof-deal");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Dec 1, Pat Doe, Ethos, $1,200, number E123: the carrier does not list it; the client is not one of our leads; no real call on our dialer");
    expect(rows[1]).toHaveTextContent("Dec 1, no client name, Newbridge: a carrier we cannot read; the client is one of our leads; no real call on our dialer");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryAllByTestId("proof-deal")).toHaveLength(0);
  });

  it("names a real call as evidence, never as proof", () => {
    expect(whyLine({ proof: "call", why: "no_writing_code", lead_origin: "ours", talk_seconds: 1500 }))
      .toBe("no writing code of theirs on file, and no other code lists it; the client is one of our leads; talked 25 minutes on our dialer");
    expect(whyLine({ proof: "none", why: "something_new", lead_origin: "unknown", talk_seconds: 0 }))
      .toBe("not on a carrier record; no phone or name to match; no real call on our dialer");
  });

  it("is not shown to anyone the server refuses", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not allowed", code: "42501" } });
    const { container } = show();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("shows a failed read as an error, never as a clean bill", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
    show();
    expect(await screen.findByTestId("deal-proof")).toBeInTheDocument();
    expect(screen.queryByText(/Every posted deal has a carrier record/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("no-proof-summary")).not.toBeInTheDocument();
  });

  it("treats a reply in the wrong shape as a failed read", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    show();
    expect(await screen.findByTestId("deal-proof")).toBeInTheDocument();
    expect(screen.queryByText(/Every posted deal has a carrier record/)).not.toBeInTheDocument();
  });

  it("says so when everything posted is proven", async () => {
    rpc.mockResolvedValue({ data: { ...PAYLOAD, totals: { ...PAYLOAD.totals, no_proof: 0, no_proof_ap: 0, waiting: 0 }, agents: [PAYLOAD.agents[2]], deals: [] }, error: null });
    show();
    expect(await screen.findByText("Every posted deal has a carrier record or a real call behind it.")).toBeInTheDocument();
    expect(screen.queryAllByTestId("proof-row")).toHaveLength(0);
  });
});
