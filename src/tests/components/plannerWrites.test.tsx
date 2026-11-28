import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { format } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import AdminCalendar from "@/pages/AdminCalendar";

const state = vi.hoisted(() => ({
  receipts: [] as unknown[],
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "planner-user" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useSoundEffects", () => ({ useSoundEffects: () => ({ playSound: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => {
    let write = false;
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain,
      update: () => { write = true; return chain; },
      delete: () => { write = true; return chain; },
      single: () => chain,
      then: (resolve: (receipt: unknown) => unknown) => Promise.resolve(write ? state.receipts.shift() : {
        data: table === "admin_calendar_blocks" ? [block] : [], error: null,
      }).then(resolve),
    };
    return chain;
  } },
}));

const block = {
  id: "block", title: "Call session", start_hour: 9, end_hour: 10,
  block_date: format(new Date(), "yyyy-MM-dd"), category: "admin", notes: null, completed: false,
};

describe("planner save receipts", () => {
  it("keeps the prior state on a refused completion or a delete with no returned row", async () => {
    state.receipts = [
      { data: null, error: { message: "rejected" } },
      { data: null, error: null },
      { data: { ...block, completed: true }, error: null },
    ];
    state.success.mockClear();
    state.error.mockClear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><AdminCalendar /></QueryClientProvider>);
    expect(await screen.findByText(block.title)).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Toggle complete"));
    await waitFor(() => expect(state.error).toHaveBeenCalledTimes(1));
    expect(screen.getByText("0/1 blocks")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Delete"));
    await waitFor(() => expect(state.error).toHaveBeenCalledTimes(2));
    expect(screen.getByText(block.title)).toBeInTheDocument();
    expect(state.success).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Toggle complete"));
    expect(await screen.findByText("1/1 blocks")).toBeInTheDocument();
  });
});
