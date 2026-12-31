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
 *   ✅ A failing section stays contained, retries twice, then offers Retry
 *   ✅ A page removed by a site update asks for a reload, and says why during a call
 *   ✅ Moving to another page clears the failure
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ComponentErrorBoundary } from "@/components/ComponentErrorBoundary";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { recoverFromChunkError } from "@/lib/chunkRecovery";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";

vi.mock("@/lib/chunkRecovery", async (original) => ({
  ...(await original<typeof import("@/lib/chunkRecovery")>()),
  recoverFromChunkError: vi.fn().mockResolvedValue(true),
}));

const { insert } = vi.hoisted(() => ({ insert: vi.fn().mockResolvedValue({ error: null }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: null } }) }, from: () => ({ insert }) },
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

  beforeEach(() => { vi.useFakeTimers(); vi.mocked(recoverFromChunkError).mockClear(); insert.mockClear(); });
  afterEach(() => { vi.useRealTimers(); fail.error = null; });

  it("is contained, then offers Retry after two tries", () => {
    fail.error = new Error("bad data");
    render(page("/a"));
    expect(screen.getByText("rest of the app")).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(500); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("This section encountered an error")).toBeInTheDocument();
    fail.error = null;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("section body")).toBeInTheDocument();
  });

  it("recovers by itself when the error was passing", () => {
    fail.error = new Error("blip");
    render(page("/a"));
    fail.error = null;
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByText("section body")).toBeInTheDocument();
  });

  it("asks for the new version when a site update removed the page", () => {
    fail.error = new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/MyTasks.js");
    render(page("/a"));
    expect(recoverFromChunkError).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the latest version");
    expect(screen.getByRole("button", { name: "Reload now" })).toBeInTheDocument();
    expect(screen.queryByText(/This page was updated/)).not.toBeInTheDocument();
    expect(screen.getByText("rest of the app")).toBeInTheDocument();
  });

  it("asks the person to reload when this tab already reloaded and the page still fails", () => {
    window.sessionStorage.setItem("apex.chunk-recovery.started-at", String(Date.now()));
    fail.error = new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/MyTasks.js");
    render(page("/a"));
    window.sessionStorage.removeItem("apex.chunk-recovery.started-at");
    expect(screen.getByText("This page was updated. Reload to open it.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("logs whether the tab fixed itself or left the person stuck", async () => {
    vi.useRealTimers();
    fail.error = new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/MyTasks.js");
    render(page("/a"));
    await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    expect(insert.mock.calls[0][0].error_message).toMatch(/^\[chunk-recovering\] Failed to fetch/);
    window.sessionStorage.setItem("apex.chunk-recovery.started-at", String(Date.now()));
    render(page("/b"));
    await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(2));
    window.sessionStorage.removeItem("apex.chunk-recovery.started-at");
    expect(insert.mock.calls[1][0].error_message).toMatch(/^\[chunk-crash\] Failed to fetch/);
  });

  it("says to finish first while a call or save holds the reload", () => {
    const release = blockDeploymentRefreshWhile(() => true);
    fail.error = new Error("Unable to preload CSS for /assets/b.css");
    render(page("/a"));
    release();
    expect(screen.getByText("This page was updated. Finish your call or save first, then reload.")).toBeInTheDocument();
  });

  it("clears when the person moves to another page", () => {
    fail.error = new Error("Importing a module script failed.");
    const view = render(page("/a"));
    fail.error = null;
    view.rerender(page("/dashboard/dialer"));
    expect(screen.getByText("section body")).toBeInTheDocument();
  });
});
