/**
 * /dashboard/leads (src/pages/PurchaseLeads.tsx).
 *
 * Pinned (Sam, 2026-12-18): an agent never sees how many leads are in the pool. The
 * "Available leads" inventory card is an owner/admin control for the manual counter and
 * renders for admins only. Agents keep the header, Open My Leads, Request a lead pack and
 * the free-leads status card.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ isAdmin: false }));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isAdmin: auth.isAdmin }),
}));
vi.mock("@/hooks/useSoundEffects", () => ({
  useSoundEffects: () => ({ playSound: vi.fn() }),
}));
vi.mock("@/components/dashboard/FreeLeadsStatusCard", () => ({
  FreeLeadsStatusCard: () => <div data-testid="free-leads-card" />,
}));
vi.mock("@/integrations/supabase/client", () => {
  const settings = [{ key: "readymode_available_leads", value: "48213", updated_at: "2026-12-18T00:00:00Z" }];
  const counter = { count: 1200, updated_at: "2026-12-18T00:00:00Z" };
  const from = (table: string) => {
    const result = table === "system_settings"
      ? { data: settings, error: null }
      : table === "lead_counter"
        ? { data: counter, error: null }
        : table === "agents"
          ? { data: { id: "agent-1" }, error: null }
          : { data: null, error: null };
    const q: Record<string, unknown> = {};
    for (const k of ["select", "in", "eq", "neq", "limit", "update"]) q[k] = () => q;
    q.maybeSingle = () => Promise.resolve(result);
    q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return q;
  };
  return { supabase: { from } };
});

import PurchaseLeads from "@/pages/PurchaseLeads";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PurchaseLeads />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("PurchaseLeads lead inventory", () => {
  beforeEach(() => {
    auth.isAdmin = false;
  });

  it("never shows an agent how many leads are in the pool", async () => {
    renderPage();
    await screen.findByTestId("free-leads-card");
    // Let the inventory read settle so a late render cannot sneak the figure in.
    await waitFor(() => expect(screen.getByText("Open My Leads")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("Available leads")).toBeNull();
    expect(screen.queryByText(/48,213|48213|1,200\+/)).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/\b\d{1,3}(,\d{3})+\b/);
    expect(screen.getByText("Request a lead pack")).toBeTruthy();
  });

  it("keeps the counter card for admins", async () => {
    auth.isAdmin = true;
    renderPage();
    expect(await screen.findByText("Available leads")).toBeTruthy();
    expect(await screen.findByText("48,213")).toBeTruthy();
  });
});
