import "@testing-library/jest-dom/vitest";
/** LeadsWaitingCard (MP-BEST-3, 2026-11-19): Home says when leads are waiting, and says nothing when none are. */
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ reply: { data: [] as unknown, error: null as unknown }, rpc: vi.fn() }));
const access = vi.hoisted(() => ({ allowed: true, isPending: false, isError: false }));
vi.mock("@/hooks/useAgentMomentum", () => ({ useAgentMomentum: () => ({
  data: { has_agent: true, deals_today: 1, goal: 2, personal_deal_goal: 2, ap_today: 700, ap_target: 1000, review_goal: 1, reviews_today: 0 },
  refetch: vi.fn(),
}) }));
// The day plan marks a first deal with a burst; jsdom has no canvas for it.
vi.mock("@/lib/celebrate", async (orig) => ({ ...(await orig<typeof import("@/lib/celebrate")>()), celebrate: async () => undefined }));
vi.mock("@/hooks/useLeadAccess", () => ({ useLeadAccess: () => ({ data: { allowed: access.allowed }, isPending: access.isPending, isError: access.isError }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => { db.rpc(...args);
  // Translate the existing row fixtures to the server's count contract.
  if (!Array.isArray(db.reply.data)) return Promise.resolve(db.reply);
  const rows = db.reply.data.map((r: MyLeadRow) => ({ ...r, callable_now: r.callable_now === true }));
  return Promise.resolve({ data: { ...leadsWaitingSummary(rows), posWaiting: 0 }, error: null }); } } }));

import { LeadsWaitingCard } from "@/components/dashboard/LeadsWaitingCard";
import { leadsWaitingSummary, type MyLeadRow } from "@/lib/myLeads";

const row = (n: number, status: string, callable_now: boolean | null = true) => ({ item_id: `i-${n}`, status, callable_now });
function renderCard(cachedLeads?: unknown[], withPlan = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cachedLeads) qc.setQueryData(["my-leads", "waiting"], { ...leadsWaitingSummary(cachedLeads as MyLeadRow[]), posWaiting: 0 });
  return render(<QueryClientProvider client={qc}><MemoryRouter><LeadsWaitingCard withPlan={withPlan} /></MemoryRouter></QueryClientProvider>);
}

describe("leadsWaitingSummary", () => {
  it("counts what still needs a call, splits out call backs and never-called, and holds back closed hours", () => {
    const w = leadsWaitingSummary([
      row(1, "new"), row(2, "new"), row(3, "callback"), row(4, "appointment"), row(5, "no_answer"),
      row(6, "new", false), row(7, "sold"), row(8, "not_interested"), row(9, "do_not_call"), row(10, "bad_number"),
    ]);
    expect(w).toEqual({ open: 6, toCall: 5, callbacks: 0, neverCalled: 2, closedHours: 1, scheduled: 0, followupsWithoutTime: 2, held: 0 });
  });
  it("treats a row with no calling-hours verdict as workable, as My Leads does", () => {
    expect(leadsWaitingSummary([{ item_id: "x", status: "new" }]).toCall).toBe(1);
  });
});

describe("LeadsWaitingCard", () => {
  beforeEach(() => { db.reply = { data: [], error: null }; db.rpc.mockClear(); access.allowed = true; access.isPending = false; access.isError = false; });

  it("loads only the summary for 3,000 leads and keeps the policyholder count", async () => {
    db.reply = { data: { open: 3000, toCall: 2700, callbacks: 20, neverCalled: 2500, closedHours: 120,
      scheduled: 80, followupsWithoutTime: 40, held: 100, posWaiting: 505 }, error: null };
    renderCard(undefined, true);
    expect(await screen.findByText(/2700 ready · 20 due/)).toBeInTheDocument();
    expect(db.rpc.mock.calls).toEqual([["my_lead_waiting_counts"]]);
    expect(screen.getByText("505 POS ready")).toBeInTheDocument();
  });

  it("keeps Home usable while the counts function is missing during deploy", async () => {
    db.reply = { data: null, error: { code: "PGRST202", message: "Function missing from schema cache" } };
    renderCard(undefined, true);
    const notice = await screen.findByTestId("leads-waiting-error");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).not.toHaveTextContent("PGRST202");
    expect(screen.getByRole("link", { name: "Open My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(db.rpc.mock.calls).toEqual([["my_lead_waiting_counts"]]);
  });

  it("does not silently show a partial count or fall back to a list", async () => {
    db.reply = { data: { open: 3000, toCall: 200 }, error: null };
    renderCard();
    expect(await screen.findByTestId("leads-waiting-error")).toBeInTheDocument();
    expect(db.rpc.mock.calls).toEqual([["my_lead_waiting_counts"]]);
  });

  it("never recommends a held, scheduled or unconfirmed call in the producer plan", async () => {
    db.reply = { data: [
      { ...row(1, "new"), attrs: { blocked: true } },
      row(2, "new", null), row(3, "new", false),
      { ...row(4, "callback"), attrs: { callback_at: "2099-12-18T12:00:00Z" } },
    ], error: null };
    renderCard(undefined, true);
    expect(await screen.findByText("Sharpen the close")).toBeInTheDocument();
    expect(screen.queryByText("Work my leads")).toBeNull();
    // nothing counts as ready or due, so the header draws no counter at all
    expect(screen.queryByText(/\d+ ready/)).toBeNull();
  });

  it("keeps a cached plan hidden if the access check fails", () => {
    access.isError = true;
    renderCard([row(1, "new")], true);
    expect(screen.queryByLabelText("Today's production plan")).toBeNull();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("renders nothing for someone holding no leads", async () => {
    const { container } = renderCard();
    await waitFor(() => expect(container.querySelector('[data-testid="leads-waiting"]')).toBeNull());
    expect(container.textContent).toBe("");
  });

  it("renders nothing when every lead has been worked", async () => {
    db.reply = { data: [row(1, "sold"), row(2, "not_interested")], error: null };
    const { container } = renderCard();
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it("says how many to call, warm ones first, and links to My Leads", async () => {
    db.reply = { data: [row(1, "new"), row(2, "new"), row(3, "callback"), row(4, "no_answer"), row(5, "new", false)], error: null };
    renderCard();
    const card = await screen.findByTestId("leads-waiting");
    expect(card.textContent).toContain("4 leads to work");
    expect(card.textContent).toContain("1 follow-up needs an agreed time · 2 awaiting a first outcome · 1 more open later");
    expect(screen.getByRole("link", { name: /Work my leads/ }).getAttribute("href")).toBe("/dashboard/my-leads");
  });

  it("says calling hours are closed when leads are held but none can be called right now", async () => {
    db.reply = { data: [row(1, "new", false)], error: null };
    renderCard();
    const card = await screen.findByTestId("leads-waiting");
    expect(card.textContent).toContain("Calling hours are closed for your 1 lead");
    expect(screen.getByRole("link", { name: /See my leads/ })).toBeTruthy();
  });

  it("a failed read says so instead of passing for no leads", async () => {
    db.reply = { data: null, error: { message: "boom" } };
    renderCard();
    expect((await screen.findByTestId("leads-waiting-error")).textContent).toContain("Your leads did not load");
  });

  it("shows a future-only queue as scheduled rather than closed hours or due work", async () => {
    db.reply = { data: [{ ...row(1, "callback"), attrs: { callback_at: "2099-11-28T12:00:00Z" } }], error: null };
    renderCard();
    const card = await screen.findByTestId("leads-waiting");
    expect(card).toHaveTextContent("1 lead scheduled for later");
    expect(card).not.toHaveTextContent("Calling hours are closed");
    expect(card).not.toHaveTextContent("follow-ups due");
  });

  it("guides an unqualified agent to the Leads requirements without fetching or exposing cached leads", () => {
    access.allowed = false;
    renderCard([row(1, "new")]);
    expect(screen.getByRole("heading", { name: "Get ready for Leads" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Review Leads requirements" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(screen.queryByTestId("leads-waiting")).toBeNull();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("does not fetch leads while eligibility is pending", () => {
    access.isPending = true;
    access.allowed = false;
    const { container } = renderCard();
    expect(container.textContent).toBe("");
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("holds the plan's space while access or leads load, so Home does not jump", async () => {
    access.isPending = true;
    const first = renderCard(undefined, true);
    expect(screen.getByTestId("day-plan-loading")).toBeInTheDocument();
    first.unmount();
    access.isPending = false;
    renderCard(undefined, true);
    expect(screen.getByTestId("day-plan-loading")).toBeInTheDocument();
    expect(await screen.findByLabelText("Today's production plan")).toBeInTheDocument();
    expect(screen.queryByTestId("day-plan-loading")).toBeNull();
  });

  it("offers an access recheck without treating a failed eligibility read as no leads", () => {
    access.allowed = false;
    access.isError = true;
    renderCard();
    expect(screen.getByRole("link", { name: "Check Leads access" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
