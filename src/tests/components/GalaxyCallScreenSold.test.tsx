import { useDialerEngine } from "@/lib/galaxyDialerEngine";
// Sold on the Galaxy call screen (Sam 12-10). A Sold on a real call pauses the line and hands the person to Post a Deal;
// a Sold on a call under 30 seconds asks "did they really buy?" first (Zach's 9-second Sold), and saves only on Yes.
import { describe, expect, it, vi, beforeEach } from "vitest";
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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.sent.length = 0;
  fx.card = null;
  fx.callFirst = [];
  fx.done = [];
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

it("shows the address and learned facts without putting list metadata in the card or notes", async () => {
  fx.card = {
    lead: { address: "123 Example Lane", city: "Phoenix", zip: "85001", lead_type: "Veterans" },
    profile: { wants: "Coverage for burial costs" },
  };
  const m = mount();
  m.step("incall", "t1", Date.now() - 5_000);
  await act(async () => { vi.advanceTimersByTime(600); });
  expect(screen.getByRole("heading", { name: "MARIA LOPEZ" })).toBeVisible();
  expect(screen.getByText("123 Example Lane")).toBeVisible();
  expect(screen.getByText("Phoenix, Arizona 85001")).toBeVisible();
  expect(screen.getByText("Coverage for burial costs")).toBeVisible();
  expect(screen.queryByText("Lead type")).not.toBeInTheDocument();
  expect(screen.queryByText("Veterans")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Call notes" })).toHaveValue("Asked about burial coverage.");
  fireEvent.blur(screen.getByRole("textbox", { name: "Call notes" }));
  expect(fx.sent.filter((command) => command.fn === "notes")).toEqual([]);
});

it.each([1, 2, 3])("shows Galaxy attempt %i and the source separately from what the person said", async (attempt) => {
  const text = `Final expense · Grade B · Galaxy attempt ${attempt} · File says veteran · unconfirmed`;
  fx.card = { profile: { notes: [
    { kind: "lead_context", text }, { text: "Call in the afternoon" }, { text: "Has a question" }, { text: "Wants a quote" },
  ] } };
  const m = mount();
  m.step("incall", "t1", Date.now() - 5000);
  await act(async () => { vi.advanceTimersByTime(600); });
  expect(screen.getByRole("region", { name: "Lead information" })).toHaveTextContent(text);
  expect(screen.getAllByText(text)).toHaveLength(1);
  expect(screen.getByText("Wants a quote")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Call notes" })).toHaveValue("Asked about burial coverage.");
  expect(screen.queryByText(/lead age days/i)).toBeNull();
});

it.each([["6025550100", true], ["6025550199", false]])(
  "keeps a callback until a matching call is observed (%s)",
  async (phone10, matching) => {
    fx.callFirst = [{ id: "53", kind: "callback", phone10, first_name: "Maria" }];
    const m = mount();
    m.step("paused", "t1", null);
    await act(async () => { vi.advanceTimersByTime(600); });
    fireEvent.click(await screen.findByRole("button", { name: "Call" }));
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(fx.sent).toContainEqual({ fn: "dial_number", phone: phone10 });
    expect(fx.done).toEqual([]);
    m.step("incall", "t2", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(fx.done).toEqual(matching ? [{ p_id: 53 }] : []);
  },
);

it("ignores a previous session's dead row and ends a newly reported dead call only once", () => {
  fx.feed.state = row("dead", "previous");
  const m = mount();
  expect(fx.sent.filter(c => c.fn === "hangup")).toHaveLength(0);
  m.step("incall", "current", Date.now());
  m.step("dead", "ended", Date.now());
  m.step("dead", "ended-again", Date.now());
  expect(fx.sent.filter(c => c.fn === "hangup")).toHaveLength(1);
});

it("filters the POS queue without resuming the underlying line", async () => {
  useDialerEngine.getState().selectPos(true);
  try {
    fx.callFirst = [
      { id: "91", kind: "callback", phone10: "6025550199", first_name: "Other" },
      { id: "92", kind: "policyholder", phone10: "6025550100", first_name: "Maria", reason: "Americo" },
    ];
    const m = mount();
    m.step("paused", "t1", null);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(await screen.findByText("Paused")).toBeVisible();
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.queryByText("Start calling")).toBeNull();
    expect(fx.sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Start POS auto-dial" }));
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(fx.sent).toEqual([{ fn: "dial_number", phone: "6025550100" }]);
    fx.card = { policy: { client_name: "Maria Example" } };
    fx.callFirst.push({ id: "93", kind: "policyholder", phone10: "4145550101" });
    m.step("incall", "t2", Date.now());
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(await screen.findByText("Maria Example")).toBeVisible();
    m.step("saved", "saved", null);
    m.step("paused", "t3", null);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(fx.done).toEqual([{ p_id: 92 }]);
    expect(fx.sent.filter(c => c.fn !== "pause")).toEqual([{ fn: "dial_number", phone: "6025550100" }, { fn: "dial_number", phone: "4145550101" }]);
    fireEvent.click(screen.getByRole("button", { name: "Pause POS" }));
    expect(useDialerEngine.getState().posRunning).toBe(false);
  } finally {
    act(() => useDialerEngine.getState().restart());
  }
});

it("hides and restores the script without interrupting the call or losing contact data", async () => {
  fx.card = { lead: { email: "client@example.org" } };
  const m = mount();
  m.step("incall", "t1", Date.now());
  await act(async () => { vi.advanceTimersByTime(600); });
  fireEvent.click(screen.getByRole("button", { name: "Hide script" }));
  expect(screen.queryByLabelText("Call script")).toBeNull();
  expect(await screen.findByText("client@example.org")).toBeVisible();
  expect(screen.getByText("Date of birth")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show script" }));
  expect(screen.getByLabelText("Call script")).toBeVisible();
  expect(fx.sent).toEqual([]);
});
