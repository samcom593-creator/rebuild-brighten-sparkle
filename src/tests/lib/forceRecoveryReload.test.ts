import { afterEach, describe, expect, it, vi } from "vitest";
import { forceRecoveryReload, recoveryNavigation } from "@/lib/chunkRecovery";
import { PREPARE_TIMEOUT_MS } from "@/lib/deploymentRefresh";

const navigatorWithWorker = navigator as Navigator & { serviceWorker?: unknown };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (navigatorWithWorker as { serviceWorker?: unknown }).serviceWorker;
  sessionStorage.clear();
});

// 2026-12-19: "Reload now" and "Refresh Page" called window.location.reload(), which the service worker answered
// from the same stale page. 0 of 42 stuck rows from one Safari user carried the _apex_refresh marker.
describe("the Reload now button", () => {
  it("opens the current page again, marked so the service worker leaves it to the network", async () => {
    const go = vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    window.history.replaceState({}, "", "/dashboard/my-leads?tab=today");
    await forceRecoveryReload();
    expect(go).toHaveBeenCalledOnce();
    const url = new URL(go.mock.calls[0][0]);
    expect(url.pathname).toBe("/dashboard/my-leads");
    expect(url.searchParams.get("tab")).toBe("today");
    expect(url.searchParams.get("_apex_refresh")).toBeTruthy();
  });

  it("unregisters the old worker first", async () => {
    const go = vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    const unregister = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistrations: vi.fn().mockResolvedValue([{ unregister }]) },
    });
    await forceRecoveryReload();
    expect(unregister).toHaveBeenCalledOnce();
    expect(go).toHaveBeenCalledOnce();
  });

  it("still reloads when the browser never answers the worker clean-up", async () => {
    vi.useFakeTimers();
    const go = vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistrations: () => new Promise(() => {}) },
    });
    const pressed = forceRecoveryReload();
    await vi.advanceTimersByTimeAsync(PREPARE_TIMEOUT_MS - 100);
    expect(go).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await pressed;
    expect(go).toHaveBeenCalledOnce();
  });

  it("does not start the automatic-reload cooldown", async () => {
    vi.spyOn(recoveryNavigation, "go").mockImplementation(() => {});
    await forceRecoveryReload();
    expect(sessionStorage.getItem("apex.chunk-recovery.started-at")).toBeNull();
  });
});
