import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MondayRollCall } from "@/components/dashboard/MondayRollCall";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const zero = (over: Record<string, unknown>) => ({
  agent_id: "z1", name: "Zach Example", manager_name: "Chudi Example", days_since_deal: 8, last_deal_on: "2026-11-30",
  lifetime: 2003.62, prev_gross: 640, phone: "6025550100", email: null, mark: null, mark_note: null, ...over,
});
let zeroRows: Array<Record<string, unknown>>;
let zeroError: { message: string } | null;

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><MondayRollCall /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  zeroError = null;
  zeroRows = [zero({}), zero({ agent_id: "z2", name: "Meja Example", days_since_deal: 11, prev_gross: 0, phone: null, email: "meja@example.invalid", mark: "texted" })];
  api.rpc.mockReset().mockImplementation(async (fn: string) => {
    if (fn === "owner_monday_rollcall") return { data: { monday: "2026-12-14", is_today: false, rows: [] }, error: null };
    if (fn === "owner_zero_earner_calls") return zeroError ? { data: null, error: zeroError } : { data: { ok: true, monday: "2026-12-14", total: zeroRows.length, rows: zeroRows }, error: null };
    return { data: { ok: true }, error: null };
  });
});

describe("Monday roll call: sold before, $0 this month", () => {
  it("lists them most recent seller first with a number to call and what they were making", async () => {
    mount();
    expect(await screen.findByRole("heading", { name: "Sold before, $0 this month" })).toBeVisible();
    const zach = screen.getByText("Zach Example").closest("li")!;
    expect(within(zach).getByText("Last deal 8 days ago · under Chudi Example · $2,004 earned all time")).toBeVisible();
    expect(within(zach).getByText("Had made $640 by this date last month")).toBeVisible();
    expect(within(zach).getByRole("button", { name: "Call Zach Example" })).toBeEnabled();
    // No phone on file: the call button is off and the email is printed instead.
    const meja = screen.getByText("Meja Example").closest("li")!;
    expect(within(meja).getByRole("button", { name: "No usable phone on file for Meja Example" })).toBeDisabled();
    expect(within(meja).getByText("Email: meja@example.invalid")).toBeVisible();
    // Only the one not yet marked still counts as a call to make.
    expect(screen.getByText("To call").nextElementSibling).toHaveTextContent("1");
    expect(api.rpc).toHaveBeenCalledWith("owner_zero_earner_calls", { p_limit: 40 });
  });

  it("saves the result of the call with the roll call's own marks and reloads the list", async () => {
    mount();
    const zach = (await screen.findByText("Zach Example")).closest("li")!;
    fireEvent.click(within(zach).getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(api.rpc).toHaveBeenCalledWith("owner_monday_rollcall_mark", { p_agent_id: "z1", p_mark: "no_answer" }));
    await waitFor(() => expect(api.rpc.mock.calls.filter(([fn]) => fn === "owner_zero_earner_calls")).toHaveLength(2));
  });

  it("shows nothing when nobody qualifies, and says so when the list fails", async () => {
    zeroRows = [];
    mount();
    await waitFor(() => expect(api.rpc).toHaveBeenCalledWith("owner_zero_earner_calls", { p_limit: 40 }));
    await waitFor(() => expect(document.querySelector(".animate-pulse")).toBeNull());
    expect(screen.queryByRole("heading", { name: "Sold before, $0 this month" })).toBeNull();
  });

  it("reports a failed load instead of an empty list", async () => {
    zeroError = { message: "not allowed" };
    mount();
    expect(await screen.findByText("The $0 call list could not load: not allowed")).toBeVisible();
  });
});
