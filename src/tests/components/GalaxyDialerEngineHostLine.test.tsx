/**
 * The line host's wiring for PR #560 (findings 3, 4, 7 and 12). The decisions live in galaxyDialerLine and are tested
 * there; these render the real host, so putting the old wiring back turns them red. The call screen is a stub: the
 * status it would report is set on the engine store by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DialerSession } from "@/lib/galaxyDialer";

type User = { id: string; email: string };

const fx = vi.hoisted(() => ({
  user: null as User | null,
  seat: (async () => null) as () => Promise<unknown>,
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: fx.user, isAdmin: false }) }));
vi.mock("@/hooks/useAgentIdentity", () => ({ useAgentIdentity: () => ({ identity: null }) }));
vi.mock("@/hooks/useQuietLineMover", () => ({ useQuietLineMover: () => undefined }));
vi.mock("@/components/dialer/GalaxyCallScreen", () => ({ GalaxyCallScreen: () => <div data-testid="call-screen" /> }));
vi.mock("@/lib/galaxyDialerQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/galaxyDialerQueries")>()),
  loadDialerSession: vi.fn(() => fx.seat()),
  loadMyDialerLeads: vi.fn(async () => ({ ok: false })),
  reportPhoneFailed: vi.fn(async () => false),
}));
vi.mock("@/lib/galaxyDialer", async (orig) => ({
  ...(await orig<typeof import("@/lib/galaxyDialer")>()),
  postDialerLogin: vi.fn(),
  sendDialerCommand: vi.fn(async () => true),
}));
vi.mock("@/lib/galaxyPhone", async (orig) => ({
  ...(await orig<typeof import("@/lib/galaxyPhone")>()),
  startPhone: vi.fn(async () => "ready"),
  stopPhone: vi.fn(),
}));

import GalaxyDialerEngineHost from "@/components/dialer/GalaxyDialerEngineHost";
import { postDialerLogin, sendDialerCommand } from "@/lib/galaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { startPhone, stopPhone, useGalaxyPhone } from "@/lib/galaxyPhone";

const AGENT: User = { id: "u1", email: "agent@example.com" };
const OTHER: User = { id: "u2", email: "other@example.com" };
const SEAT: DialerSession = { ok: true, login: "seat-1", pass: "pw", campaigns: ["GXVET"], phone: null };
const PHONE = { ext: "9001", secret: "phone-secret" };
const START_FAILED = "Could not verify your line. Press Start dialing to try again.";

const real = { restart: useDialerEngine.getState().restart, bounce: useDialerEngine.getState().bounce };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const tree = () => (
    <MemoryRouter><QueryClientProvider client={client}><GalaxyDialerEngineHost /></QueryClientProvider></MemoryRouter>
  );
  const r = render(tree());
  return { client, again: () => act(() => { r.rerender(tree()); }) };
}

/** restart as a spy. passThrough false leaves the run set, so only the render itself can take the frame away. */
function spyRestart(passThrough: boolean) {
  const spy = vi.fn(() => { if (passThrough) real.restart(); });
  useDialerEngine.setState({ restart: spy });
  return spy;
}

const status = (s: string | null) => act(() => { useDialerEngine.getState().setCallStatus(s); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const rings = () => vi.mocked(sendDialerCommand).mock.calls.filter(([, cmd]) => cmd.fn === "ring_phone").length;
const frame = () => screen.queryByTitle("Dialer phone");

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.mocked(postDialerLogin).mockClear();
  vi.mocked(sendDialerCommand).mockClear();
  vi.mocked(startPhone).mockClear();
  vi.mocked(stopPhone).mockClear();
  fx.user = AGENT;
  fx.seat = async () => SEAT;
  useGalaxyPhone.setState({ status: "off", answered: 0, drops: 0 });
  useDialerEngine.getState().start(AGENT.id, "GXVET");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  act(() => {
    useDialerEngine.setState({ restart: real.restart, bounce: real.bounce, slot: null });
    real.restart();
  });
});

describe("finding 3: the site sign-in and the line", () => {
  it("keeps the same frame through a sign-out or failed refresh while a call is live", async () => {
    const m = mount();
    const held = await screen.findByTitle("Dialer phone");
    status("incall");
    const restart = spyRestart(true);

    // useAuth sets the user to null and clears the query cache.
    fx.user = null;
    m.client.clear();
    m.again();
    expect(frame()).toBe(held);

    // The call screen's reads then fail, so the status it reports goes blank.
    status(null);
    await settle();
    expect(frame()).toBe(held);
    expect(screen.getByTestId("call-screen")).toBeInTheDocument();
    expect(restart).not.toHaveBeenCalled();
    expect(useDialerEngine.getState().run).not.toBeNull();
  });

  it.each([
    ["not on a call", null, false],
    ["on a call", "incall", false],
    ["on a call after a sign-out", "incall", true],
  ])("ends the line on the same render when a different user signs in (%s)", async (_label, callStatus, signedOutFirst) => {
    const m = mount();
    await screen.findByTitle("Dialer phone");
    status(callStatus);
    if (signedOutFirst) {
      fx.user = null;
      m.again();
      expect(frame()).not.toBeNull();
    }
    const restart = spyRestart(false);
    fx.user = OTHER;
    m.again();
    expect(frame()).toBeNull();
    expect(screen.queryByTestId("call-screen")).toBeNull();
    expect(restart).toHaveBeenCalled();
  });

  it("closes the frame on a sign-out with no call live, and signs the new frame in when the agent is back", async () => {
    const m = mount();
    await screen.findByTitle("Dialer phone");
    await settle();
    expect(postDialerLogin).toHaveBeenCalledTimes(1);
    status("paused");

    fx.user = null;
    m.client.clear();
    m.again();
    expect(frame()).toBeNull();

    fx.user = AGENT;
    m.again();
    await screen.findByTitle("Dialer phone");
    await settle();
    expect(postDialerLogin).toHaveBeenCalledTimes(2);
    expect(vi.mocked(postDialerLogin).mock.calls[1][1]).toMatchObject({ VD_login: "seat-1", VD_pass: "pw" });
  });
});

describe("finding 4: the 60 second seat re-check", () => {
  it.each(["incall", "dead", "dispo"])("a seat switched off while %s keeps the frame, then closes the line once the call is over", async (live) => {
    const m = mount();
    const held = await screen.findByTitle("Dialer phone");
    status(live);
    const restart = spyRestart(true);

    fx.seat = async () => ({ ok: false, reason: "seat_off" });
    await act(async () => { await m.client.refetchQueries(); });
    await settle();
    expect(frame()).toBe(held);
    expect(restart).not.toHaveBeenCalled();

    status("ready");
    await settle();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(useDialerEngine.getState().run).toBeNull();
    expect(frame()).toBeNull();
  });
});

describe("finding 7: the Galaxy phone on a closed session", () => {
  it.each(["offline", "problem"])("signs the phone out and never asks the dialer to ring it once the session is %s", async (closed) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fx.seat = async () => ({ ...SEAT, phone: PHONE });
    useGalaxyPhone.setState({ status: "ready", answered: 0, drops: 0 });
    mount();
    await screen.findByTitle("Dialer phone");
    await waitFor(() => expect(postDialerLogin).toHaveBeenCalledTimes(1));

    // Open session: the phone signs in and the page asks the dialer to ring it.
    expect(startPhone).toHaveBeenCalledWith(PHONE);
    await act(async () => { vi.advanceTimersByTime(3_100); });
    expect(rings()).toBeGreaterThan(0);
    expect(stopPhone).not.toHaveBeenCalled();

    status(closed);
    expect(stopPhone).toHaveBeenCalled();
    const before = rings();
    await act(async () => { vi.advanceTimersByTime(9_100); });
    expect(rings()).toBe(before);

    // A dropped phone is rung back after 2.5 seconds, but not into a closed session.
    act(() => { useGalaxyPhone.setState({ answered: 1, drops: 1 }); });
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(rings()).toBe(before);
  });

  it("keeps the phone signed in and ringing while the session is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fx.seat = async () => ({ ...SEAT, phone: PHONE });
    useGalaxyPhone.setState({ status: "ready", answered: 0, drops: 0 });
    mount();
    await waitFor(() => expect(postDialerLogin).toHaveBeenCalledTimes(1));
    status("paused");
    await act(async () => { vi.advanceTimersByTime(6_100); });
    expect(startPhone).toHaveBeenCalledWith(PHONE);
    expect(stopPhone).not.toHaveBeenCalled();
    expect(rings()).toBeGreaterThanOrEqual(2);
  });
});

describe("finding 12: Start before the seat answers", () => {
  it("a failed seat check right after Start goes back to Start with a note", async () => {
    fx.seat = async () => { throw new Error("network down"); };
    const bounce = vi.fn(real.bounce);
    const restart = spyRestart(true);
    useDialerEngine.setState({ bounce });
    mount();
    await waitFor(() => expect(useDialerEngine.getState().run).toBeNull());
    expect(bounce).toHaveBeenCalledWith(START_FAILED);
    expect(restart).not.toHaveBeenCalled();
    expect(useDialerEngine.getState().startNote).toBe(START_FAILED);
    expect(frame()).toBeNull();
  });

  it("shows Connecting your line on the stage until the seat answers", async () => {
    const answers: Array<(s: DialerSession) => void> = [];
    fx.seat = () => new Promise((resolve) => { answers.push(resolve); });
    // The stage is measured once; no animation frame loop in the test.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const stage = document.createElement("div");
    document.body.appendChild(stage);
    try {
      act(() => { useDialerEngine.setState({ slot: stage }); });
      mount();
      await settle();
      expect(screen.getByText("Connecting your line")).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Checking your seat");
      expect(frame()).toBeNull();

      await act(async () => { answers.forEach((answer) => answer(SEAT)); });
      await settle();
      expect(frame()).toBeInTheDocument();
      expect(screen.queryByText("Connecting your line")).toBeNull();
    } finally {
      stage.remove();
    }
  });
});
