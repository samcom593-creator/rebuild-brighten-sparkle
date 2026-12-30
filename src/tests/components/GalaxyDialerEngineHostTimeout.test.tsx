// The first seat read is the only thing between Start and the line. If it never answers, the 15 second limit must
// fail the start check (back to Start with a note) instead of holding the stage on "Connecting your line" forever
// (PR 2, item 3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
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
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { useGalaxyPhone } from "@/lib/galaxyPhone";

const AGENT: User = { id: "u1", email: "agent@example.com" };
const START_FAILED = "Could not verify your line. Press Start dialing to try again.";

const real = { restart: useDialerEngine.getState().restart, bounce: useDialerEngine.getState().bounce };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const tree = () => (
    <MemoryRouter><QueryClientProvider client={client}><GalaxyDialerEngineHost /></QueryClientProvider></MemoryRouter>
  );
  const r = render(tree());
  return { again: () => act(() => { r.rerender(tree()); }) };
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined);
  fx.user = AGENT;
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

describe("first read limit", () => {
  it("a first seat read that never answers fails the start check after the limit instead of holding the stage", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fx.seat = () => new Promise(() => { });
    const bounce = vi.fn(real.bounce);
    const restart = vi.fn(real.restart);
    useDialerEngine.setState({ bounce, restart });

    // The stage is measured once; no animation frame loop in the test.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const stage = document.createElement("div");
    document.body.appendChild(stage);
    try {
      act(() => { useDialerEngine.setState({ slot: stage }); });
      mount();
      await settle();
      expect(screen.getByText("Connecting your line")).toBeInTheDocument();
      expect(bounce).not.toHaveBeenCalled();

      // The read hangs: the 15 second limit fails it, the one retry hangs out the same limit, and the start check
      // then goes back to Start with a note.
      await act(async () => { vi.advanceTimersByTime(15_000); });
      await settle();
      await act(async () => { vi.advanceTimersByTime(15_000); });
      await settle();
      expect(bounce).toHaveBeenCalledWith(START_FAILED);
      expect(useDialerEngine.getState().run).toBeNull();
      expect(useDialerEngine.getState().startNote).toBe(START_FAILED);
    } finally {
      stage.remove();
    }
  });
});
