import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ sync: vi.fn(), query: vi.fn(), invalidate: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn(), error: vi.fn() }));
const phone = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.query, useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock("@/lib/contractingRequests", async (original) => ({ ...await original<typeof import("@/lib/contractingRequests")>(), syncContractingSheet: mocks.sync }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, warning: mocks.warning, message: mocks.message, error: mocks.error } }));
import { ContractingRequestsBoard } from "@/components/contracting/ContractingRequestsBoard";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockReturnValue({ isLoading: false, isError: false, data: { agents: 0, requests: 0, rows: [], default_advance: null, sheet: { id: null, queued: 0, failed: 0, last_synced_at: null } } });
});
describe("contracting sheet receipts", () => {
  it("reports partial failure even when the sync HTTP result is ok", async () => {
    mocks.sync.mockResolvedValue({ ok: true, processed: 3, synced: 2, failed: 1 });
    render(<MemoryRouter><ContractingRequestsBoard /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Sync sheet now" }));
    await waitFor(() => expect(mocks.warning).toHaveBeenCalledWith("2 sheet writes confirmed; 1 failed. Review the affected requests."));
    expect(mocks.success).not.toHaveBeenCalled();
  });
  it("reports zero confirmed writes without claiming every request is in sync", async () => {
    mocks.sync.mockResolvedValue({ ok: true, processed: 0, synced: 0, failed: 0 });
    render(<MemoryRouter><ContractingRequestsBoard /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Sync sheet now" }));
    await waitFor(() => expect(mocks.message).toHaveBeenCalledWith("Sync finished: 0 writes confirmed, 0 checked. Check individual request receipts."));
    expect(mocks.success).not.toHaveBeenCalled();
  });
});

describe("contracting list on a phone", () => {
  const person = (n: number) => ({ agent_id: `a${n}`, display_name: `Agent ${n}`, npn: null, direct_upline: null, status: "missing_information", missing: ["npn"], owner: "agent", next_action: `Ask agent ${n} for the NPN` });
  const load = (count: number) => mocks.query.mockReturnValue({ isLoading: false, isError: false, data: { agents: count, requests: 0, rows: Array.from({ length: count }, (_, i) => person(i)), default_advance: null, sheet: { id: null, queued: 0, failed: 0, last_synced_at: null } } });
  it("shows the next action and what is missing on each card, 20 at a time", () => {
    phone.on = true; load(25);
    render(<MemoryRouter><ContractingRequestsBoard /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Ask agent 0 for the NPN")).toBeInTheDocument();
    expect(screen.getAllByText(/^Missing: /)).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Show 5 more of 5" }));
    expect(screen.getAllByText(/^Missing: /)).toHaveLength(25);
    phone.on = false;
  });
  it("keeps the full table on a desktop", () => {
    phone.on = false; load(25);
    render(<MemoryRouter><ContractingRequestsBoard /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.getAllByRole("row")).toHaveLength(26);
  });
});
