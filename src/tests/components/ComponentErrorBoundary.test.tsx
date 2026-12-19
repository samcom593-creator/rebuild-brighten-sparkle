/**
 * ComponentErrorBoundary.test.tsx
 *
 * Tests for src/components/ComponentErrorBoundary.tsx — section-level error
 * boundary with auto-retry (MAX_RETRIES = 2) and per-component DB logging.
 *
 * 2026-12-17: this header used to call the failure paths untestable "in jsdom".
 *   They were broken in production: while a retry was due, render() returned the
 *   children, which threw again inside the boundary, so React handed the error to
 *   the root boundary and the whole app was replaced. The tests below fail on
 *   that version.
 *
 * What IS tested:
 *   ✅ Renders children normally when no error
 *   ✅ Does not show fallback text when no error
 *   ✅ Accepts optional `name` prop without crashing
 *   ✅ Multiple children render when no error
 *
 *   ✅ A failing section stays contained, retries twice, then offers Try again
 *   ✅ A page removed by a site update shows "Loading the latest version", and says why during a call
 *   ✅ Inside the 2-minute cooldown it offers Load latest version, never an error card (2026-12-19)
 *   ✅ The buttons do the full recovery reload, not window.location.reload() (2026-12-19)
 *   ✅ Moving to another page clears the failure
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ComponentErrorBoundary } from "@/components/ComponentErrorBoundary";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { recoverFromChunkError, recoveryNavigation } from "@/lib/chunkRecovery";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";

vi.mock("@/lib/chunkRecovery", async (original) => ({
  ...(await original<typeof import("@/lib/chunkRecovery")>()),
  recoverFromChunkError: vi.fn().mockResolvedValue(true),
}));

function Safe({ text = "safe content" }: { text?: string }) {
  return <div>{text}</div>;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── happy path ────────────────────────────────────────────────────────────────
describe("ComponentErrorBoundary — happy path", () => {
  it("renders children when no error occurs", () => {
    render(
      <ComponentErrorBoundary>
        <Safe />
      </ComponentErrorBoundary>
    );
    expect(screen.getByText("safe content")).toBeInTheDocument();
  });

  it("does not show error fallback text when children render normally", () => {
    render(
      <ComponentErrorBoundary>
        <Safe />
      </ComponentErrorBoundary>
    );
    expect(screen.queryByText(/encountered an error/i)).not.toBeInTheDocument();
  });

  it("accepts the optional name prop without crashing", () => {
    render(
      <ComponentErrorBoundary name="metrics-widget">
        <Safe />
      </ComponentErrorBoundary>
    );
    expect(screen.getByText("safe content")).toBeInTheDocument();
  });

  it("renders multiple children when no error occurs", () => {
    render(
      <ComponentErrorBoundary>
        <Safe text="first" />
        <Safe text="second" />
      </ComponentErrorBoundary>
    );
    expect(screen.getByText("first")).toBeInTheDocument();
    expect(screen.getByText("second")).toBeInTheDocument();
  });

  it("renders deeply nested children without error", () => {
    render(
      <ComponentErrorBoundary>
        <div>
          <section>
            <Safe text="deep" />
          </section>
        </div>
      </ComponentErrorBoundary>
    );
    expect(screen.getByText("deep")).toBeInTheDocument();
  });
});

// ── failures ──────────────────────────────────────────────────────────────────
describe("ComponentErrorBoundary — a failing section", () => {
  const fail = { error: null as Error | null };
  function Section() {
    if (fail.error) throw fail.error;
    return <div>section body</div>;
  }
  const page = (path: string) => (
    <ErrorBoundary>
      <p>rest of the app</p>
      <ComponentErrorBoundary resetKey={path}><Section /></ComponentErrorBoundary>
    </ErrorBoundary>
  );

  beforeEach(() => { vi.useFakeTimers(); vi.mocked(recoverFromChunkError).mockClear(); });
  afterEach(() => { vi.useRealTimers(); fail.error = null; });

  it("is contained, then offers Try again after two tries", () => {
    fail.error = new Error("bad data");
    render(page("/a"));
    expect(screen.getByText("rest of the app")).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(500); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("This section did not load.")).toBeInTheDocument();
    fail.error = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("section body")).toBeInTheDocument();
  });

  it("recovers by itself when the error was passing", () => {
    fail.error = new Error("blip");
    render(page("/a"));
    fail.error = null;
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByText("section body")).toBeInTheDocument();
  });

  it("loads the new version when a site update removed the page", () => {
    fail.error = new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/MyTasks.js");
    render(page("/a"));
    expect(recoverFromChunkError).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the latest version");
    expect(screen.getByRole("button", { name: "Reload now" })).toBeInTheDocument();
    expect(screen.getByText("rest of the app")).toBeInTheDocument();
  });

  it("says it opens after the call while a call or save holds the reload", () => {
    const release = blockDeploymentRefreshWhile(() => true);
    fail.error = new Error("Unable to preload CSS for /assets/b.css");
    render(page("/a"));
    release();
    expect(screen.getByText("This page was updated. It opens when your call or save ends.")).toBeInTheDocument();
  });

  // 2026-12-19: 99 of 389 stale-chunk rows were caught here; the card was red, said "error", and its Reload was a
  // plain reload the service worker answered from the same stale page.
  it("never shows an error card or a Retry for a site update", () => {
    fail.error = new TypeError("Importing a module script failed.");
    render(page("/a"));
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByText(/encountered an error|did not load|went wrong/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry|try again/i })).not.toBeInTheDocument();
  });

  it("offers Load latest version inside the reload cooldown, and the press does the full recovery", async () => {
    const go = vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    sessionStorage.setItem("apex.chunk-recovery.started-at", String(Date.now()));
    fail.error = new TypeError("Cannot read properties of undefined (reading 'default')");
    render(page("/a"));
    expect(screen.getByText("A newer version is ready. Load it to open this page.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load latest version" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(go).toHaveBeenCalledOnce();
    expect(new URL(go.mock.calls[0][0]).searchParams.get("_apex_refresh")).toBeTruthy();
    sessionStorage.clear();
  });

  it("the root boundary shows the update screen, not the crash screen, inside the cooldown", async () => {
    const go = vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    sessionStorage.setItem("apex.chunk-recovery.started-at", String(Date.now()));
    function Shell(): never { throw new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/AuthenticatedShell.js"); }
    render(<ErrorBoundary><Shell /></ErrorBoundary>);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
    expect(screen.getByText("A newer version is ready")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load latest version" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(go).toHaveBeenCalledOnce();
    sessionStorage.clear();
  });

  it("the root boundary reloads by itself outside the cooldown", () => {
    function Shell(): never { throw new TypeError("Importing a module script failed."); }
    render(<ErrorBoundary><Shell /></ErrorBoundary>);
    expect(screen.getByText("Loading the latest version")).toBeInTheDocument();
    expect(recoverFromChunkError).toHaveBeenCalledTimes(1);
  });

  it("clears when the person moves to another page", () => {
    fail.error = new Error("Importing a module script failed.");
    const view = render(page("/a"));
    fail.error = null;
    view.rerender(page("/dashboard/dialer"));
    expect(screen.getByText("section body")).toBeInTheDocument();
  });
});
