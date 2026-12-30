// 2026-12-29: a saved deal whose number was already on the book was resent 8 times,
// then sat behind "1 deal needs attention" with no name, no reason and no way to clear it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

import { OfflineSyncStatus, sendQueuedEntry } from "@/components/layout/OfflineSyncStatus";
import { clearQueue, enqueue, flushQueue, isFinalRefusal, isParked, readQueueForUser } from "@/lib/offlineQueue";
import { supabase } from "@/integrations/supabase/client";

vi.mock("@/lib/dealCelebrations", () => ({ announcePostedDealReceipt: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "user-a" } }) }));
vi.mock("@/hooks/useBrand", () => ({ useBrand: () => ({ shortName: "Galaxy" }) }));

const rpc = vi.mocked(supabase.rpc) as unknown as ReturnType<typeof vi.fn>;
const key = "55555555-5555-4555-8555-555555555555";
const duplicate = "A deal with this application or policy number already exists";
const save = (ownerUserId = "user-a") => enqueue({ ownerUserId, kind: "submit_apex_deal", idempotencyKey: key,
  args: { p_idempotency_key: key }, label: "Synthetic Client · TEST-1" });

describe("a saved deal the server has refused", () => {
  beforeEach(() => { clearQueue(); rpc.mockReset(); });

  it.each([["23505", 409], ["22023", 400], ["23514", 400], ["P0001", 400], ["42501", 403]])("%s stops after one send", async (code, status) => {
    save();
    rpc.mockResolvedValue({ data: null, error: { message: duplicate, code }, status });
    await flushQueue(sendQueuedEntry, "user-a");
    expect(isParked(readQueueForUser("user-a")[0])).toBe(true);
    await flushQueue(sendQueuedEntry, "user-a", { ignoreBackoff: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([["42501", 401], ["PGRST303", 401], ["57014", 504], ["", 520], [undefined, 0]])("%s with status %s is still tried again", async (code, status) => {
    expect(isFinalRefusal(code, status)).toBe(false);
    save();
    rpc.mockResolvedValue({ data: null, error: { message: "busy", code }, status });
    await flushQueue(sendQueuedEntry, "user-a");
    expect(readQueueForUser("user-a")[0].attempts).toBe(1);
  });

  it("names the deal and the reason, and removes only that copy after a second tap", async () => {
    save(); save("user-b");
    rpc.mockResolvedValue({ data: null, error: { message: duplicate, code: "23505" }, status: 409 });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><OfflineSyncStatus /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText(duplicate)).toBeInTheDocument();
    expect(screen.getByText("Synthetic Client · TEST-1")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /Remove saved copy/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Remove saved copy/ }));
    expect(readQueueForUser("user-a")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(readQueueForUser("user-a")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Remove saved copy/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(readQueueForUser("user-a")).toHaveLength(0);
    expect(readQueueForUser("user-b")).toHaveLength(1);
  });
});
