/**
 * The background access check must not take away a page someone is working on.
 * Until 2026-12-29 one failed check (a phone waking without signal, a slow reply,
 * a busy database) swapped the whole workspace for a retry screen.
 */
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "@/hooks/useAuth";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { supabase } from "@/integrations/supabase/client";

const rpc = vi.mocked(supabase.rpc);
type Reply = { data: unknown; error: { message: string } | null; status: number };
const admitted: Reply = { data: true, error: null, status: 200 };
const failed = (status: number): Reply => ({ data: null, error: { message: "failed" }, status });
const answer = (reply: Reply) => rpc.mockReturnValue({ abortSignal: () => Promise.resolve(reply) } as never);

function DealForm() {
  const [value, setValue] = useState("");
  return <input aria-label="Client" value={value} onChange={event => setValue(event.target.value)} />;
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const returnToTab = async () => {
  await tick(16_000);
  await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(50); });
};
const retryScreen = () => screen.queryByText("Account access couldn’t be checked");

async function openForm() {
  render(
    <MemoryRouter>
      <AuthProvider><ProtectedRoute><DealForm /></ProtectedRoute></AuthProvider>
    </MemoryRouter>,
  );
  await tick(100);
}

beforeEach(async () => {
  // Load on-demand modules before the clock is faked.
  await import("@/shared/api/queryClient");
  vi.useFakeTimers();
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation(callback => (
    { data: { subscription: { id: "test", callback, unsubscribe: vi.fn() } } }
  ));
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session: { user: { id: "agent" }, access_token: "t", refresh_token: "r" } }, error: null,
  } as never);
  vi.mocked(supabase.from).mockImplementation((table: string) => {
    const reply = { data: table === "user_roles" ? [{ role: "agent" }] : null, error: null };
    const chain: Record<string, unknown> = {};
    for (const step of ["select", "eq", "order", "limit", "abortSignal"]) chain[step] = () => chain;
    chain.maybeSingle = async () => reply;
    chain.then = (done: (value: unknown) => unknown) => Promise.resolve(reply).then(done);
    return chain as never;
  });
  answer(admitted);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([
  ["no signal", 0],
  ["a busy database", 503],
  ["a server timeout", 504],
])("keeps the page and what was typed when the check meets %s", async (_name, status) => {
  await openForm();
  fireEvent.change(screen.getByLabelText("Client"), { target: { value: "Half-typed name" } });
  answer(failed(status));
  for (let i = 0; i < 4; i += 1) await returnToTab();
  expect(retryScreen()).toBeNull();
  expect(screen.getByLabelText("Client")).toHaveValue("Half-typed name");
});

it("keeps the page when the check never answers", async () => {
  await openForm();
  rpc.mockReturnValue({ abortSignal: () => new Promise(() => {}) } as never);
  await returnToTab();
  await tick(9_000);
  expect(retryScreen()).toBeNull();
  expect(screen.getByLabelText("Client")).toBeInTheDocument();
});

it("asks again by itself after a failed check, and still closes the page if access ended", async () => {
  await openForm();
  answer(failed(503));
  await returnToTab();
  const asked = rpc.mock.calls.length;
  answer({ data: false, error: null, status: 200 });
  await tick(15_100);
  expect(rpc.mock.calls.length).toBeGreaterThan(asked);
  expect(screen.queryByLabelText("Client")).toBeNull();
});

it("forgives one refusal but closes the page on the second in a row", async () => {
  await openForm();
  answer(failed(401));
  await returnToTab();
  expect(screen.getByLabelText("Client")).toBeInTheDocument();
  await tick(15_100);
  expect(retryScreen()).toBeInTheDocument();
});

it("opens the page by itself once a failed first check starts working", async () => {
  answer(failed(503));
  await openForm();
  expect(retryScreen()).toBeInTheDocument();
  answer(admitted);
  await tick(15_100);
  expect(screen.getByLabelText("Client")).toBeInTheDocument();
});
