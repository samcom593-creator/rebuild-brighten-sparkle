/**
 * Supabase replays SIGNED_IN whenever a tab regains focus. On 2026-12-29 that was
 * 2,156 "sign-ins" from 22 people in a day, each redrawing the whole signed-in app.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { setTelemetryUser, track } from "@/shared/telemetry/track";

vi.mock("@/shared/telemetry/track", async original => ({ ...(await original<object>()), track: vi.fn(), setTelemetryUser: vi.fn() }));

type Listener = (event: string, session: unknown) => unknown;
const sessionFor = (id: string, token: string) => ({ user: { id }, access_token: token, refresh_token: "r" });
let emit: (event: string, session: unknown) => Promise<void>;
let draws = 0;
let seen: ReturnType<typeof useAuth>;
function Page() { draws += 1; seen = useAuth(); return null; }
const signIns = () => vi.mocked(track).mock.calls.filter(([name]) => name === "auth.signed_in").length;

beforeEach(async () => {
  draws = 0;
  vi.mocked(track).mockClear();
  let listener: Listener = () => {};
  emit = (event, session) => act(async () => {
    await listener(event, session);
    await new Promise(done => setTimeout(done, 20));
  });
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation(callback => {
    listener = callback as Listener;
    return { data: { subscription: { id: "test", callback, unsubscribe: vi.fn() } } };
  });
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: sessionFor("agent", "one") }, error: null } as never);
  vi.mocked(supabase.rpc).mockReturnValue({ abortSignal: () => Promise.resolve({ data: true, error: null, status: 200 }) } as never);
  vi.mocked(supabase.from).mockImplementation((table: string) => {
    const reply = { data: table === "user_roles" ? [{ role: "agent" }] : null, error: null };
    const chain: Record<string, unknown> = {};
    for (const step of ["select", "eq", "order", "limit", "abortSignal"]) chain[step] = () => chain;
    chain.maybeSingle = async () => reply;
    chain.then = (done: (value: unknown) => unknown) => Promise.resolve(reply).then(done);
    return chain as never;
  });
  render(<AuthProvider><Page /></AuthProvider>);
  await waitFor(() => { expect(seen.user?.id).toBe("agent"); expect(seen.isLoading).toBe(false); });
  await act(async () => { await new Promise(done => setTimeout(done, 20)); });
});

it("does not redraw the app or record a sign-in when the tab comes back", async () => {
  const before = draws;
  for (let i = 0; i < 5; i += 1) await emit("SIGNED_IN", sessionFor("agent", "one"));
  expect(draws).toBe(before);
  expect(signIns()).toBe(0);
  // Page views and speed rows still carry the person's id.
  expect(setTelemetryUser).toHaveBeenLastCalledWith("agent");
});

it("still takes a renewed token, from a replay or a refresh", async () => {
  await emit("SIGNED_IN", sessionFor("agent", "two"));
  expect(seen.session?.access_token).toBe("two");
  await emit("TOKEN_REFRESHED", sessionFor("agent", "three"));
  expect(seen.session?.access_token).toBe("three");
});

it("still takes updated account details that keep the same token", async () => {
  const updated = { ...sessionFor("agent", "one"), user: { id: "agent", email: "new@example.com" } };
  await emit("USER_UPDATED", updated);
  expect(seen.session?.user.email).toBe("new@example.com");
});

it("still switches people and records it when someone else signs in", async () => {
  await emit("SIGNED_IN", sessionFor("manager", "four"));
  expect(seen.user?.id).toBe("manager");
  expect(signIns()).toBe(1);
});

it("still signs out", async () => {
  await emit("SIGNED_OUT", null);
  expect(seen.user).toBeNull();
  expect(seen.session).toBeNull();
});
