import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; title: string; body: string; type: string; link: string; read_at: string | null; created_at: string; priority: null };
const db = vi.hoisted(() => ({ rows: [] as unknown[], marked: [] as string[][] }));
vi.mock("@/hooks/useAuth", () => { const user = { id: "user-a" }; return { useAuth: () => ({ user }) }; });
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: db.rows, error: null }) }) }) }),
      update: (patch: { read_at: string }) => ({ eq: () => ({ in: async (_: string, ids: string[]) => {
        db.marked.push(ids);
        db.rows = (db.rows as Row[]).map((row) => ids.includes(row.id) ? { ...row, ...patch } : row);
        return { error: null };
      } }) }),
    }),
  },
}));
import MyNotifications from "@/pages/MyNotifications";

const row = (n: number, read: boolean, link = "/dashboard/my-leads"): Row => ({ id: `n-${n}`, title: `Callback ${n}`, body: "Call now.", type: "lead_followup_reminder",
  link, read_at: read ? "2026-12-01T00:00:00Z" : null, created_at: "2026-12-28T18:00:00Z", priority: null });
const mount = () => render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MyNotifications /></QueryClientProvider></MemoryRouter>);

beforeEach(() => { db.rows = []; db.marked = []; });
afterEach(cleanup);

describe("my notifications", () => {
  it("keeps the new tags after opening the page marks them read", async () => {
    db.rows = [row(1, false), row(2, false), row(3, true)];
    mount();
    await waitFor(() => expect(db.marked).toEqual([["n-1", "n-2"]]));
    await waitFor(() => expect((db.rows as Row[]).every((r) => r.read_at)).toBe(true));
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.getAllByText("new")).toHaveLength(2);
    expect(screen.getByText("3 total · 2 new")).toBeInTheDocument();
    expect(db.marked).toHaveLength(1);
  });

  it("draws twenty at a time", async () => {
    db.rows = Array.from({ length: 45 }, (_, n) => row(n, true));
    mount();
    expect(await screen.findAllByText(/^Callback/)).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Show more (25 left)" }));
    fireEvent.click(screen.getByRole("button", { name: "Show more (5 left)" }));
    expect(screen.getAllByText(/^Callback/)).toHaveLength(45);
    expect(screen.queryByRole("button", { name: /Show more/ })).not.toBeInTheDocument();
  });
});
