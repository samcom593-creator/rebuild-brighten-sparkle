/**
 * Sam 2026-12-25: owner-only one-tap unsubscribe. Pre-ticked = one-click senders he has not opened in
 * 30 days. A sender without the one-click header can never be ticked or sent.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, rpc: [] as Array<{ fn: string; args: unknown }>, allowed: true }));
vi.mock("@/hooks/useSamPrivateAccess", () => ({ useSamPrivateAccess: () => ({ allowed: db.allowed, userId: "sam" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/looseSupabase", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "order"]) chain[m] = () => chain;
  chain.limit = () => Promise.resolve({ data: db.rows, error: null });
  return { looseSupabase: {
    from: () => chain,
    rpc: (fn: string, args: unknown) => { db.rpc.push({ fn, args }); return Promise.resolve({ data: { requested: 1 }, error: null }); },
  } };
});

import OwnerUnsubscribe, { preTicked, senderStatus, type BulkSender } from "@/pages/OwnerUnsubscribe";

const row = (over: Partial<BulkSender>): BulkSender => ({
  sender: "news@shop.example", sender_name: "Shop", messages_30d: 12, opened_30d: 0, last_received_at: null,
  one_click: true, status: "listed", finished_at: null, result: null, ...over,
});
const rows = [
  row({}),
  row({ sender: "read@paper.example", sender_name: "Paper", opened_30d: 4 }),
  row({ sender: "old@list.example", sender_name: "Old List", one_click: false }),
  row({ sender: "gone@done.example", sender_name: "Done", status: "unsubscribed" }),
];
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OwnerUnsubscribe /></QueryClientProvider>);

beforeEach(() => { db.rows = rows; db.rpc = []; db.allowed = true; });

describe("OwnerUnsubscribe", () => {
  it("pre-ticks only one-click senders he has not opened in 30 days", () => {
    expect(preTicked(rows)).toEqual(["news@shop.example"]);
    expect(senderStatus(rows[2])).toBe("No safe unsubscribe. Stays with the archive rules.");
  });

  it("a sender with no one-click header cannot be ticked, and the button sends only the ticked safe senders", async () => {
    mount();
    const unsafe = (await screen.findByLabelText("Unsubscribe from Old List")) as HTMLInputElement;
    expect(unsafe.disabled).toBe(true);
    expect((screen.getByLabelText("Unsubscribe from Shop") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Unsubscribe from Paper") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText("Unsubscribe from Done") as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(screen.getByLabelText("Unsubscribe from Paper"));
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe ticked (2)" }));
    await waitFor(() => expect(db.rpc).toEqual([{ fn: "owner_unsubscribe_request", args: { p_senders: ["news@shop.example", "read@paper.example"] } }]));
  });

  it("renders nothing for anyone the owner check has not allowed", () => {
    db.allowed = false;
    const { container } = mount();
    expect(container.textContent).toBe("");
    expect(db.rpc).toEqual([]);
  });
});
