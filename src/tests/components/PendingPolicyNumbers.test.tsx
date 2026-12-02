import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PendingPolicyNumbers } from "@/components/deals/PendingPolicyNumbers";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "writer" }, isLoading: false }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: false }) }));
vi.mock("@/lib/invalidateOperationalTruth", () => ({ invalidateOperationalTruth: vi.fn() }));

function row(deal_id: string, client_name: string, minutes: number, released_at: string | null = null) {
  return { deal_id, client_name, carrier_name: "Ethos", pending_since: new Date().toISOString(),
    release_at: new Date(Date.now() + minutes * 60_000).toISOString(), released_at,
    resolved_at: null, lead_id: released_at ? "lead" : null };
}

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><PendingPolicyNumbers /></QueryClientProvider>);
}

describe("Pending policy numbers in Book of Business", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("shows a countdown, an ended hold and a confirmed return as distinct states", async () => {
    rpc.mockResolvedValue({ data: [
      row("1", "Still held", 360), row("2", "Ready", -30), row("3", "Released", -60, new Date().toISOString()),
    ], error: null });
    open();
    expect(await screen.findByText("6h 0m remaining")).toBeVisible();
    expect(screen.getByText("Seven-day hold ended")).toBeVisible();
    expect(screen.getByText("Returned to POS leads")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Add policy number" })).toHaveLength(3);
  });

  it("rejects placeholder numbers, verifies a matching saved receipt and supports a late correction", async () => {
    rpc.mockResolvedValueOnce({ data: [row("3", "Released", -60, new Date().toISOString())], error: null })
      .mockResolvedValueOnce({ data: { dealId: "another deal", policyNumber: "FI648542197" }, error: null })
      .mockResolvedValueOnce({ data: { dealId: "3", policyNumber: "FI648542197" }, error: null });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Add policy number" }));
    const field = screen.getByLabelText("Carrier policy number");
    const save = screen.getByRole("button", { name: "Save number" });
    fireEvent.change(field, { target: { value: "pending" } });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Enter the number shown by the carrier/);
    expect(rpc).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "FI648542197 " } });
    fireEvent.click(save);
    expect(await screen.findByText(/could not be confirmed/)).toBeVisible();
    expect(invalidateOperationalTruth).not.toHaveBeenCalled();
    fireEvent.click(save);
    expect(await screen.findByText("Policy number saved.")).toBeVisible();
    expect(rpc).toHaveBeenLastCalledWith("complete_pending_policy_number", { p_deal_id: "3", p_policy_number: "FI648542197" });
    await waitFor(() => expect(invalidateOperationalTruth).toHaveBeenCalledOnce());
  });

  it("shows an error and offers a read retry when the deadlines are unavailable", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error("Temporary failure") }).mockResolvedValueOnce({ data: [], error: null });
    open();
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("Pending policy numbers could not load");
    fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
