import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { DealCarrierStatusCard, type DealStatusRow } from "@/components/dashboard/DealCarrierStatusCard";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const id = (i: number) => "10700000-0000-4000-9000-" + String(i).padStart(12, "0");
const original: DealStatusRow = {
  key: id(1), agent_id: id(2), agent: "First Writer", client: "Avery Rowan", carrier: "Ethos", underwriter: null, product: "Term",
  policy_number: "E12", annual_premium: 600.01, posted_date: "2026-12-03", counted: true, from_portal: false, comp_split: true,
  bucket: "active", label: "Active", status_raw: null, changed_on: null, close_reason: null,
};
const assist: DealStatusRow = { ...original, key: "shared-deal:" + id(1), agent_id: id(3), agent: "Assisting Agent", annual_premium: 400, client: null, policy_number: null };
function display(rows: DealStatusRow[]) {
  rpc.mockResolvedValue({ data: { deals: rows }, error: null });
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DealCarrierStatusCard /></MemoryRouter></QueryClientProvider>);
}
describe("policy status and assists", () => {
  it("shows one policy with two credits and flags separate candidates without combining their AP", async () => {
    const first = { ...original, key: id(4), policy_number: "ABC", agent: "Third Agent", client: "Mark Lee", comp_split: false };
    const second = { ...first, key: id(5), agent_id: id(6), agent: "Fourth Agent", policy_number: "OTHER", annual_premium: 635 };
    display([assist, first, original, second]);
    expect(await screen.findByRole("tab", { name: "All 3" })).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("$1,000.01")).toBeInTheDocument();
    expect(screen.getByText(/Assist by Assisting Agent/)).toHaveTextContent("$600.01 AP · Assist by Assisting Agent · $400.00 AP");
    fireEvent.click(screen.getByRole("tab", { name: "Possible double posts 2" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("$635.00")).toBeInTheDocument();
  });

  it("shows an assist-only viewer their pending share and never infers the writer's AP", async () => {
    display([{...assist, annual_premium: null, split_share_pending: true}]);
    expect(await screen.findByRole("tab", {name:"All 1"})).toBeInTheDocument();
    expect(screen.getByText("AP pending")).toBeInTheDocument();
    expect(screen.queryByText("First Writer")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab",{name:/Possible double posts/})).not.toBeInTheDocument();
  });
});
