import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DealCarrierStatusCard, type DealStatusRow } from "@/components/dashboard/DealCarrierStatusCard";

const rpc = vi.hoisted(() => vi.fn());
const viewer = vi.hoisted(() => ({ effectiveRole: "admin" as string }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => viewer }));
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
beforeEach(() => { viewer.effectiveRole = "admin"; });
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

describe("agent view is a service list, not a loss table", () => {
  const rows = (): DealStatusRow[] => [
    { ...original, key: id(10), comp_split: false, bucket: "active", label: "In force" },
    { ...original, key: id(11), comp_split: false, bucket: "lapsed", label: "Lapsed / cancelled", policy_number: "L1" },
    { ...original, key: id(12), comp_split: false, bucket: "declined", label: "Declined", counted: false, policy_number: "D1" },
    { ...original, key: id(13), comp_split: false, bucket: "missing", label: "Not found in carrier portal · check", policy_number: "M1" },
  ];

  it("keeps the full taxonomy for owners and managers", async () => {
    display(rows());
    expect(await screen.findByRole("tab", { name: "All 4" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Never placed 1" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "At risk / charged back 1" })).toBeInTheDocument();
    expect(screen.getByText(/not counted in production/)).toBeInTheDocument();
  });

  it("shows an agent placed deals plus one Policies to save chip, with no loss labels", async () => {
    viewer.effectiveRole = "agent";
    display(rows());
    expect(await screen.findByRole("heading", { name: /Your deals/ })).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "All 3" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Never placed/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Not in portal/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /At risk/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Submitted/ })).toBeNull();
    expect(screen.queryByText(/not counted in production/)).toBeNull();
    expect(screen.queryByText("Declined")).toBeNull();
    expect(screen.queryByText(/Lapsed/)).toBeNull();
    expect(screen.getByText("Save this policy")).toBeInTheDocument();
    expect(screen.getByText("Confirm with carrier")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Policies to save 1" }));
    expect(screen.getByRole("link", { name: "Work my clients" })).toHaveAttribute("href", "/dashboard/agent-pipeline");
  });

  it("gives an agent a forward-looking empty state", async () => {
    viewer.effectiveRole = "agent";
    display([]);
    expect(await screen.findByText("Your deals for this period show up here as you post them.")).toBeInTheDocument();
    expect(screen.queryByText(/No deals in this period/)).toBeNull();
  });

  it("pins the agent branch in source", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/DealCarrierStatusCard.tsx"), "utf8");
    expect(src).toContain('{ key: "save", label: "Policies to save"');
    expect(src).toContain("!agentView && !d.counted");
  });
});
