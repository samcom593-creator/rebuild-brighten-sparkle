import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ list: [] as Array<[string, unknown]>, status: { agent: true, name: "Cari Mullen", licensed: true, login: null, request: null } as Record<string, unknown>, deny: false }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (fn: string, args: unknown) => {
    calls.list.push([fn, args]);
    if (calls.deny) return Promise.resolve({ data: null, error: { message: "Owner only." } });
    if (fn === "dialer_login_request") { calls.status = { ...calls.status, request: { status: "pending", detail: null, requested_at: "2026-12-09T23:00:00Z", done_at: null } }; return Promise.resolve({ data: { ok: true }, error: null }); }
    return Promise.resolve({ data: calls.status, error: null });
  } },
}));
import { DialerLoginPanel } from "@/components/leads/DialerLoginPanel";

const show = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DialerLoginPanel userId="u-cari" /></MemoryRouter></QueryClientProvider>);

describe("Create dialer login button", () => {
  it("sends the request for that agent and then says it is being made", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Create dialer login" }));
    await waitFor(() => expect(calls.list).toContainEqual(["dialer_login_request", { p_user_id: "u-cari" }]));
    expect(await screen.findByText("Making the dialer login. About a minute.")).toBeInTheDocument();
  });
  it("shows nothing to anyone the database refuses", async () => {
    calls.deny = true;
    const { container } = show();
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.querySelector("[data-testid=dialer-login-panel]")).toBeNull();
    calls.deny = false;
  });
});
