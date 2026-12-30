// A dialer command that never answers must count as failed after 15 seconds, so the screen never sits busy on a hung
// network: the outcome tap falls to the existing failure note instead of waiting forever (PR 2, item 1).
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { DialerState } from "@/lib/galaxyDialer";

const fx = vi.hoisted(() => ({
  feed: { state: null as unknown, loaded: true, statusSeenAt: 0, callSeenAt: null as number | null, stale: false },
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
vi.mock("@/components/dialer/DialerSoldDeals", () => ({
  DialerSoldDeals: (props: { fresh: Array<{ firstName: string; phone: string; leadSource: string }>; autoOpenKey: string | null }) => {
    fx.sold.push({ fresh: props.fresh, autoOpenKey: props.autoOpenKey });
    return null;
  },
}));
vi.mock("@/components/dialer/GalaxyBringIn", () => ({ GalaxyBringIn: () => null }));
vi.mock("@/components/dialer/GalaxyDialPad", () => ({ GalaxyDialPad: () => null }));

import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";

// No mock for sendDialerCommand here: the real one must run so its 15 second limit can fire.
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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.card = null;
  fx.callFirst = [];
  fx.done = [];
  fx.sold.length = 0;
  fx.feed = { state: row("paused", "t0"), loaded: true, statusSeenAt: Date.now() - 5000, callSeenAt: null, stale: false };
  // The dialer never answers: the command must fail on the limit, not on the network.
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => { })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("command timeout on the call screen", () => {
  it("a command that never answers fails after 15 seconds and shows the failure note", async () => {
    const m = mount();
    m.step("incall", "t1", Date.now() - 9_000);
    await act(async () => { vi.advanceTimersByTime(600); });
    m.step("dispo", "t2", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });

    const requests = vi.mocked(fetch).mock.calls;
    const before = requests.length;
    fireEvent.click(screen.getByRole("button", { name: /Not interested/ }));
    expect(screen.queryAllByText(/did not reach the dialer/)).toHaveLength(0);
    // The tap sent exactly one request, and it is still allowed to finish.
    expect(requests.length).toBe(before + 1);
    const signal = (requests[before][1] as RequestInit).signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    await act(async () => { vi.advanceTimersByTime(15_000); });
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(screen.getAllByText(/did not reach the dialer/).length).toBeGreaterThan(0);
    // Past the limit the request is cancelled, so it cannot land late on top of the agent's second press.
    expect(signal.aborted).toBe(true);
  });
});
