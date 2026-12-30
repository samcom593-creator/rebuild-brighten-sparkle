/**
 * The dialer line lives in GalaxyDialerEngineHost, above every page. Unmounting it hangs up the phone
 * (stopPhone) and removes the dialer frame, so nothing else on the page may be able to unmount it.
 *
 * error_logs, 2026-12-10..17: after a site update, small background widgets in tabs opened before it failed to
 * load (the bring-in listener, the session warning). One failure reached the root ErrorBoundary and replaced
 * the whole app, line included. The real App is rendered here, and the failure happens while the line is up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

const { broken, unmounted } = vi.hoisted(() => {
  let name: string | null = null;
  const subs = new Set<() => void>();
  return {
    broken: {
      get: () => name,
      set: (next: string | null) => { name = next; subs.forEach((s) => s()); },
      subscribe: (s: () => void) => { subs.add(s); return () => { subs.delete(s); }; },
    },
    unmounted: vi.fn(),
  };
});

/** Throws what the browser throws for a chunk the new deployment no longer has. */
function useBreaks(name: string) {
  if (useSyncExternalStore(broken.subscribe, broken.get) === name) {
    throw new TypeError(`Failed to fetch dynamically imported module: https://x.test/assets/${name}.js`);
  }
}

vi.mock("@/components/dialer/GalaxyDialerEngineHost", () => ({
  default: function Host() {
    useEffect(() => () => { unmounted(); }, []);
    return <div>live line</div>;
  },
}));
vi.mock("@/components/dialer/GalaxyMergeAskListener", () => ({ default: function Listener() { useBreaks("listener"); return null; } }));
vi.mock("@/components/SupabaseHealthBanner", () => ({ SupabaseHealthBanner: function Banner() { useBreaks("banner"); return null; } }));
vi.mock("@/components/dashboard/AgentProfileDrawer", () => ({ AgentProfileDrawer: function Drawer() { useBreaks("drawer"); return null; } }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: function Toaster() { useBreaks("toaster"); return null; } }));
vi.mock("@/pages/Unsubscribe", () => ({ default: function Page() { useBreaks("page"); return <div>page body</div>; } }));
vi.mock("@/shared/api/LazyQueryRoot", () => ({ LazyQueryRoot: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/useAuth", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({ user: { id: "u1", email: "agent@example.com" }, isLoading: false, roles: [], hasRole: () => false }),
  useOptionalAuth: () => null,
}));
vi.mock("@/lib/chunkRecovery", async (original) => ({
  ...(await original<typeof import("@/lib/chunkRecovery")>()),
  recoverFromChunkError: vi.fn().mockResolvedValue(true),
}));

import App from "@/App";
import { recoverFromChunkError } from "@/lib/chunkRecovery";
import { useAgentProfileDrawer } from "@/stores/agentProfileDrawer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

const originalError = console.error;

beforeEach(() => {
  console.error = vi.fn();
  broken.set(null);
  unmounted.mockClear();
  vi.mocked(recoverFromChunkError).mockClear();
  window.history.replaceState({}, "", "/unsubscribe");
  useDialerEngine.getState().start("u1", "GXVET");
});

afterEach(() => {
  cleanup();
  useDialerEngine.getState().restart();
  console.error = originalError;
});

async function openWithLineUp() {
  render(<App />);
  // The toaster arms on the first touch; the drawer on the first profile opened.
  await act(async () => {
    window.dispatchEvent(new Event("pointerdown"));
    useAgentProfileDrawer.setState({ agentId: "a1" });
  });
  await screen.findByText("live line");
  await screen.findByText("page body");
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

describe("the dialer line when something else on the page fails to load", () => {
  it.each(["listener", "banner", "drawer", "toaster"])("keeps the line and the page when the %s fails, and asks for the new version", async (part) => {
    await openWithLineUp();
    await act(async () => { broken.set(part); });
    expect(unmounted).not.toHaveBeenCalled();
    expect(screen.getByText("live line")).toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(recoverFromChunkError).toHaveBeenCalled();
  });

  it("keeps the line when the page itself fails", async () => {
    await openWithLineUp();
    await act(async () => { broken.set("page"); });
    expect(unmounted).not.toHaveBeenCalled();
    expect(screen.getByText("live line")).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(recoverFromChunkError).toHaveBeenCalled();
  });
});
