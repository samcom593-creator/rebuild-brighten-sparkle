// Sold on the Galaxy call screen (Sam 12-10). A Sold on a real call pauses the line and hands the person to Post a Deal;
// a Sold on a call under 30 seconds asks "did they really buy?" first (Zach's 9-second Sold), and saves only on Yes.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DialerState } from "@/lib/galaxyDialer";

const fx = vi.hoisted(() => ({
  feed: { state: null as unknown, loaded: true, statusSeenAt: 0, callSeenAt: null as number | null, stale: false },
  sent: [] as Array<Record<string, unknown>>,
  sold: [] as Array<{ fresh: Array<{ firstName: string; phone: string; leadSource: string }>; autoOpenKey: string | null }>,
}));
vi.mock("@/hooks/useDialerState", () => ({ useDialerState: () => fx.feed }));
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) chain[m] = () => chain;
  (chain as { then: unknown }).then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  return { supabase: { from: () => chain, rpc: vi.fn().mockResolvedValue({ data: null, error: null }) } };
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

const LEAD = { lead_id: "77", first_name: "MARIA", last_name: "LOPEZ", phone_number: "6025550100", state: "AZ", campaign: "GXAZVET", date_of_birth: "1961-04-02" };
const row = (status: DialerState["status"], at: string): DialerState => ({
  dialer_user: "tester", status, status_at: at, lead_id: status === "paused" ? null : "77", lead: status === "paused" ? null : LEAD,
  call_started_at: status === "paused" ? null : "2026-12-10T20:00:00Z", alert: null, alert_at: null, session_started_at: null, updated_at: at,
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={client}>
      <GalaxyCallScreen session={{ login: "tester", pass: "x" }} agentName="Sam" onRestart={() => {}} engineShown={false} onToggleEngine={() => {}} />
    </QueryClientProvider>
  );
  const r = render(ui());
  return { step: (status: DialerState["status"], at: string, callSeenAt: number | null) => {
    fx.feed = { ...fx.feed, state: row(status, at), statusSeenAt: Date.now() - 5000, callSeenAt };
    r.rerender(ui());
  } };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.sent.length = 0;
  fx.sold.length = 0;
  fx.feed = { state: row("paused", "t0"), loaded: true, statusSeenAt: Date.now() - 5000, callSeenAt: null, stale: false };
});

describe("Sold on the call screen", () => {
  it("a 9-second call asks first; No saves nothing, Yes saves Sold, pauses the line and hands Maria to the deal form", async () => {
    const m = mount();
    const connected = Date.now() - 9_000;
    m.step("incall", "t1", connected);
    await act(async () => { vi.advanceTimersByTime(600); });
    m.step("dispo", "t2", connected);
    await act(async () => { vi.advanceTimersByTime(600); });

    fireEvent.click(screen.getByRole("button", { name: /Sold/ }));
    expect(screen.getByRole("alertdialog", { name: "Check the sale" })).toHaveTextContent(/That call lasted 0:0\d\. Did Maria really buy\?/);
    fireEvent.click(screen.getByRole("button", { name: "No, pick again" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2500); });
    expect(fx.sent.filter((c) => c.fn === "outcome")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /Sold/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, it sold" }));
    await act(async () => { vi.advanceTimersByTime(2500); });
    expect(fx.sent.filter((c) => c.fn === "outcome").map((c) => c.code)).toEqual(["SALE"]);
    const last = fx.sold[fx.sold.length - 1];
    expect(last.autoOpenKey).toBe("6025550100");
    expect(last.fresh.map((s) => [s.firstName, s.phone, s.leadSource])).toEqual([["Maria", "(602) 555-0100", "Veteran"]]);
    // The dialer goes back to dialing after an outcome; Sold paused it instead.
    m.step("ready", "t3", null);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(fx.sent.some((c) => c.fn === "pause")).toBe(true);
  });

  it("a real call saves Sold at once, no question", async () => {
    const m = mount();
    const connected = Date.now() - 25 * 60_000;
    m.step("incall", "t1", connected);
    await act(async () => { vi.advanceTimersByTime(600); });
    m.step("dispo", "t2", connected);
    await act(async () => { vi.advanceTimersByTime(600); });
    fireEvent.click(screen.getByRole("button", { name: /Sold/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2500); });
    expect(fx.sent.filter((c) => c.fn === "outcome").map((c) => c.code)).toEqual(["SALE"]);
    expect(fx.sold[fx.sold.length - 1].autoOpenKey).toBe("6025550100");
  });
});
