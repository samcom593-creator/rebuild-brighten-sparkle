/**
 * The call screen's wiring for PR #560 (findings 5 and 6). The real state feed (useDialerState) runs against a fake
 * database: the snapshot read (galaxy_my_dialer_state, which has no event name) and the live channel (the full row,
 * event included) are driven separately.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { DialerState } from "@/lib/galaxyDialer";

type Row = DialerState;

const fx = vi.hoisted(() => ({
  /** What the snapshot read answers. Left pending, it models a slow first read. */
  snapshot: null as null | (() => Promise<{ data: unknown; error: unknown }>),
  live: new Map<string, (payload: { new: unknown }) => void>(),
  sent: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) chain[m] = () => chain;
  (chain as { then: unknown }).then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  const answer = (name: string) => ({ data: name === "galaxy_my_call_first" ? [] : null, error: null });
  return {
    supabase: {
      from: () => chain,
      rpc: (name: string) => {
        const done = Promise.resolve(answer(name));
        return {
          then: done.then.bind(done),
          abortSignal: () => (name === "galaxy_my_dialer_state" && fx.snapshot ? fx.snapshot() : done),
        };
      },
      channel: (name: string) => {
        const ch = {
          on: (_kind: string, _filter: unknown, cb: (payload: { new: unknown }) => void) => { fx.live.set(name, cb); return ch; },
          subscribe: () => ch,
        };
        return ch;
      },
      removeChannel: async () => "ok",
    },
  };
});
vi.mock("@/lib/galaxyDialer", async (orig) => ({
  ...(await orig<typeof import("@/lib/galaxyDialer")>()),
  sendDialerCommand: vi.fn(async (_s: unknown, cmd: Record<string, unknown>) => { fx.sent.push(cmd); return true; }),
}));
vi.mock("@/components/dialer/DialerSoldDeals", () => ({ DialerSoldDeals: () => null }));
vi.mock("@/components/dialer/GalaxyBringIn", () => ({ GalaxyBringIn: () => null }));
vi.mock("@/components/dialer/GalaxyDialPad", () => ({ GalaxyDialPad: () => null }));

import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

const LOGIN = "tester";
const LEAD = { lead_id: "77", first_name: "MARIA", last_name: "LOPEZ", phone_number: "6025550100", state: "AZ", campaign: "GXAZVET", comments: "", date_of_birth: "1961-04-02" };

/** A time this many seconds after Start, as the dialer writes it. */
let startedAt = 0;
const at = (sec: number) => new Date(startedAt + sec * 1000).toISOString();

function row(status: Row["status"], updated: string, extra: Partial<Row> = {}): Row {
  const onCall = status === "incall" || status === "dead" || status === "dispo";
  return {
    dialer_user: LOGIN, status, status_at: updated, lead_id: onCall ? "77" : null, lead: onCall ? LEAD : null,
    call_started_at: onCall ? at(10) : null, alert: null, alert_at: null, session_started_at: null, updated_at: updated, ...extra,
  };
}

/** The dialer's sign-in, as the live channel carries it (full row, event name included). */
function signIn(): Row {
  const t = at(1);
  return row("paused", t, { event: "logged_in", status_at: t, session_started_at: t });
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter><QueryClientProvider client={client}>
      <GalaxyCallScreen session={{ login: LOGIN, pass: "x" }} agentName="Sam" onRestart={() => {}} engineShown={false} onToggleEngine={() => {}} />
    </QueryClientProvider></MemoryRouter>,
  );
}

async function push(r: Row) {
  const cb = fx.live.get(`dialer-state-${LOGIN}`);
  if (!cb) throw new Error("live channel not subscribed");
  await act(async () => { cb({ new: r }); });
  await act(async () => { vi.advanceTimersByTime(600); });
}

const hangups = () => fx.sent.filter((c) => c.fn === "hangup").length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.sent.length = 0;
  fx.live.clear();
  fx.snapshot = null;
  useDialerEngine.getState().start("u1", "GXAZVET");
  startedAt = useDialerEngine.getState().run!.at;
});

afterEach(() => {
  act(() => { useDialerEngine.getState().restart(); });
  vi.useRealTimers();
});

describe("finding 5: the customer hung up and the automatic hang-up did not take", () => {
  it("an outcome tapped while the row still says dead sends Hang up again, then saves once the outcome step opens", async () => {
    // The first read is the row as it stood before this line (an earlier session's pause).
    fx.snapshot = async () => ({ data: row("paused", new Date(startedAt - 60_000).toISOString()), error: null });
    mount();
    await act(async () => { vi.advanceTimersByTime(600); });

    await push(row("incall", at(10)));
    await push(row("dead", at(20)));
    expect(screen.getByText("They hung up.")).toBeInTheDocument();
    expect(hangups()).toBe(1);

    // The dialer never acted on that hang-up: the row stays dead and the agent taps an outcome.
    fireEvent.click(screen.getByRole("button", { name: /Not interested/ }));
    expect(hangups()).toBe(2);
    expect(fx.sent.filter((c) => c.fn === "outcome")).toEqual([]);

    // The second hang-up takes: the outcome step opens and the queued outcome goes once it has settled.
    await push(row("dispo", at(25)));
    await act(async () => { vi.advanceTimersByTime(2_000); });
    expect(fx.sent.map((c) => c.fn).filter((fn) => fn === "hangup" || fn === "outcome")).toEqual(["hangup", "hangup", "outcome"]);
    expect(fx.sent.find((c) => c.fn === "outcome")).toMatchObject({ code: "NI" });
  });
});

describe("finding 6: the first read lands after the dialer's sign-in", () => {
  it("a sign-in that arrived on the live channel leaves Connecting and shows Start calling", async () => {
    // The snapshot read is slow and never answers in time; the sign-in comes in on the live channel first.
    fx.snapshot = () => new Promise(() => {});
    mount();
    expect(screen.getByText("Connecting your line")).toBeInTheDocument();

    await push(signIn());
    expect(screen.queryByText("Connecting your line")).toBeNull();
    expect(screen.getByRole("button", { name: "Start calling" })).toBeInTheDocument();
    expect(useDialerEngine.getState().callStatus).toBe("paused");
  });

  it("the same sign-in from the snapshot read (no event name) keeps waiting for the next change", async () => {
    const { event: _event, ...snapshot } = signIn();
    fx.snapshot = async () => ({ data: snapshot, error: null });
    mount();
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(screen.getByText("Connecting your line")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start calling" })).toBeNull();
  });
});
