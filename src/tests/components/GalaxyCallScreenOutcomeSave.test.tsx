// Two fast taps on an outcome button must save once: the second tap while the first save is in flight is ignored,
// and the guard releases when the save settles (PR 2, item 2).
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { DialerState } from "@/lib/galaxyDialer";

const fx = vi.hoisted(() => ({
  feed: { state: null as unknown, loaded: true, statusSeenAt: 0, callSeenAt: null as number | null, stale: false },
  sent: [] as Array<Record<string, unknown>>,
  card: null as unknown,
  callFirst: [] as unknown[],
  done: [] as unknown[],
  sold: [] as Array<{ fresh: Array<{ firstName: string; phone: string; leadSource: string }>; autoOpenKey: string | null }>,
}));
vi.mock("@/hooks/useDialerState", () => ({ useDialerState: () => fx.feed }));
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) chain[m] = () => chain;
  (chain as { then: unknown }).then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  return { supabase: { from: () => chain, rpc: vi.fn(async (name: string, args?: unknown) => {
    if (name === "galaxy_call_first_done") fx.done.push(args);
    return { data: name === "galaxy_my_dialer_lead_card" ? fx.card : name === "galaxy_my_call_first" ? fx.callFirst : null, error: null };
  }) } };
});
vi.mock("@/lib/galaxyDialer", async (orig) => {
  const real = await orig<typeof import("@/lib/galaxyDialer")>();
  return { ...real, sendDialerCommand: vi.fn(async (_s: unknown, cmd: Record<string, unknown>) => { fx.sent.push(cmd); return true; }) };
});
vi.mock("@/components/dialer/DialerSoldDeals", () => ({
  DialerSoldDeals: (props: { fresh: Array<{ firstName: string; phone: string; leadSource: string }>; autoOpenKey: string | null }) => {
    fx.sold.push({ fresh: props.fresh, autoOpenKey: props.autoOpenKey });
    return null;
  },
}));
vi.mock("@/components/dialer/GalaxyBringIn", () => ({ GalaxyBringIn: () => null }));
vi.mock("@/components/dialer/GalaxyDialPad", () => ({ GalaxyDialPad: () => null }));

import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";

const LEAD = { lead_id: "77", first_name: "MARIA", last_name: "LOPEZ", phone_number: "6025550100", state: "AZ", campaign: "GXAZVET", comments: "tier A; age 72; lead age days 155; Asked about burial coverage.", date_of_birth: "1961-04-02" };
const row = (status: DialerState["status"], at: string): DialerState => ({
  dialer_user: "tester", status, status_at: at, lead_id: status === "paused" ? null : "77", lead: status === "paused" ? null : LEAD,
  call_started_at: status === "paused" ? null : "2026-12-10T20:00:00Z", alert: null, alert_at: null, session_started_at: null, updated_at: at,
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <MemoryRouter><QueryClientProvider client={client}>
      <GalaxyCallScreen session={{ login: "tester", pass: "x" }} agentName="Sam" onRestart={() => {}} engineShown={false} onToggleEngine={() => {}} />
    </QueryClientProvider></MemoryRouter>
  );
  const r = render(ui());
  return { step: (status: DialerState["status"], at: string, callSeenAt: number | null) => {
    fx.feed = { ...fx.feed, state: row(status, at), statusSeenAt: Date.now() - 5000, callSeenAt };
    r.rerender(ui());
  } };
}

const outcomes = () => fx.sent.filter((c) => c.fn === "outcome");

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.sent.length = 0;
  fx.card = null;
  fx.callFirst = [];
  fx.done = [];
  fx.sold.length = 0;
  fx.feed = { state: row("paused", "t0"), loaded: true, statusSeenAt: Date.now() - 5000, callSeenAt: null, stale: false };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one outcome save per tap", () => {
  it("two fast taps on the same outcome save once, and the guard releases once the save settles", async () => {
    const m = mount();
    m.step("incall", "t1", Date.now() - 9_000);
    await act(async () => { vi.advanceTimersByTime(600); });
    m.step("dispo", "t2", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });

    const button = screen.getByRole("button", { name: /Not interested/ });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(outcomes()).toHaveLength(1);

    // The save settled and the 8 second pending window is past: a later outcome for the same call goes through
    // again (the guard was released, not left on).
    await act(async () => { vi.advanceTimersByTime(8_500); });
    m.step("incall", "t3", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });
    m.step("dispo", "t4", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });
    fireEvent.click(screen.getByRole("button", { name: /Not interested/ }));
    expect(outcomes()).toHaveLength(2);
  });
});
