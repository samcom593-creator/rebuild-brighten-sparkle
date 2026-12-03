import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { EthosPolicyReview } from "@/components/deals/EthosPolicyReview";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "writer" } }) }));
const base = { state: "matched", can_write: true, policy_revision: "rev", last_import: "2026-12-02",
  observation: { raw: null, pre: "APPROVED_INSTANT", bucket: "pending", last_seen: "2026-12-02", history: [] }, notes: [] };
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <EthosPolicyReview dealId="sale" /></QueryClientProvider>);
beforeEach(() => rpc.mockReset());

it("shows the precise Ethos observation and keeps a WhatsApp review attributed to its source", async () => {
  let saved = false;
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "record_ethos_deal_review") { saved = true; return { data: "note", error: null }; }
    return { data: { ...base, notes: saved ? [{ id: "note", source: "WhatsApp", status: "In review", note: "Follow up Friday", created_at: "2026-12-02" }] : [] }, error: null };
  });
  show();
  expect(await screen.findByText("Approved · awaiting issue")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Record a status update" }));
  fireEvent.change(screen.getByLabelText("Reported status"), { target: { value: "In review" } });
  fireEvent.change(screen.getByLabelText("Review note (optional)"), { target: { value: "Follow up Friday" } });
  fireEvent.click(screen.getByRole("button", { name: "Save update" }));
  expect(await screen.findByText("Follow up Friday")).toBeTruthy();
  expect(screen.getByText("Approved · awaiting issue")).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith("record_ethos_deal_review", expect.objectContaining({ p_source: "WhatsApp", p_status: "In review", p_policy_revision: "rev" }));
});
it("shows an unresolved match without claiming issue or payment", async () => {
  rpc.mockResolvedValue({ data: { ...base, state: "awaiting_match", observation: null }, error: null });
  show();
  expect(await screen.findByText("Awaiting a matching Ethos policy.")).toBeTruthy();
  expect(screen.queryByText(/issued, not paid/i)).toBeNull();
});
it("offers a retry when the lookup failed", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: new Error("unavailable") }).mockResolvedValue({ data: base, error: null });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("Approved · awaiting issue")).toBeTruthy());
});
