// Sales posted after 5 PM in Arizona were saved with tomorrow's sale date, because
// the form used the UTC date (26 of 208 deals in the 60 days to 2026-12-28).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

function chain(single = false): unknown {
  return new Proxy(() => chain(single), {
    get(_t, prop) {
      if (prop === "then") return (resolve: (value: unknown) => void) => resolve({ data: single ? null : [], error: null, count: 0 });
      if (prop === "maybeSingle" || prop === "single") return () => chain(true);
      return () => chain(single);
    },
    apply: () => chain(single),
  });
}
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => chain(), rpc: vi.fn().mockResolvedValue({ data: null, error: null }), auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" }, isAdmin: false, isManager: false }) }));
vi.mock("@/hooks/useMyDownline", () => ({ useMyDownline: () => ({ data: [], isSuccess: true, isLoading: false }) }));
vi.mock("@/components/shared/TeamLookupError", () => ({ TeamLookupError: () => null }));
vi.mock("@/components/celebrations/WinActionButton", () => ({ WinActionButton: () => null }));

import { SubmitDealDialog } from "@/components/deals/SubmitDealDialog";

function openForm() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><SubmitDealDialog trigger={<button type="button">Open deal form</button>} /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open deal form" }));
  fireEvent.click(screen.getByRole("button", { name: /More details/ }));
}

describe("Post a Deal dates", () => {
  // 5:46 PM in Phoenix on Dec 23 is already Dec 24 in UTC.
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-24T00:46:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("an evening sale is dated today, not tomorrow", () => {
    openForm();
    expect(screen.getByLabelText("Sale date")).toHaveValue("2026-12-23");
    expect(screen.getByLabelText("Sale date")).toHaveAttribute("max", "2026-12-23");
  });

  it("a form left open past midnight moves an untouched date, and keeps a chosen one", () => {
    openForm();
    act(() => { vi.advanceTimersByTime(8 * 3_600_000); });
    expect(screen.getByLabelText("Sale date")).toHaveValue("2026-12-24");
    fireEvent.change(screen.getByLabelText("Sale date"), { target: { value: "2026-12-20" } });
    act(() => { vi.advanceTimersByTime(24 * 3_600_000); });
    expect(screen.getByLabelText("Sale date")).toHaveValue("2026-12-20");
  });

  it("points at a birth date typed as the start date, and at an impossible birth year", () => {
    openForm();
    fireEvent.change(screen.getByLabelText("Effective date"), { target: { value: "1949-08-12" } });
    expect(screen.getByText(/more than 6 months before the sale/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: "0183-09-12" } });
    expect(screen.getByLabelText("Date of birth")).toHaveAccessibleDescription(/over 100/);
  });
});
