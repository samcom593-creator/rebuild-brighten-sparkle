import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blockDeploymentRefreshWhile, holdDeploymentSubmission, PREPARE_TIMEOUT_MS, requestDeploymentRefresh,
} from "@/lib/deploymentRefresh";
import {
  installDeploymentDrafts, readDeploymentDraft, setDeploymentDraftUser, writeDeploymentDraft,
} from "@/lib/deploymentDrafts";

const notification = vi.hoisted(() => ({ message: vi.fn() }));
vi.mock("sonner", () => ({ toast: notification }));

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
  setDeploymentDraftUser(null);
  vi.useRealTimers();
});

describe("deployment refresh", () => {
  it("waits for a dirty form and excludes sensitive fields from its draft", async () => {
    vi.useFakeTimers();
    setDeploymentDraftUser("account-a");
    installDeploymentDrafts();
    const form = document.createElement("form");
    form.id = "draft-test";
    const input = document.createElement("input");
    input.name = "summary";
    const secret = document.createElement("input");
    secret.name = "credential";
    secret.type = "password";
    form.append(input, secret);
    document.body.append(form);
    input.focus();
    input.value = "Draft note";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    secret.focus();
    secret.value = "private";
    secret.dispatchEvent(new Event("input", { bubbles: true }));
    const key = `${window.location.pathname}:draft-test`;
    expect(readDeploymentDraft("account-a", key)).toEqual({ summary: { from: "", to: "Draft note" } });
    expect(readDeploymentDraft("account-b", key)).toBeNull();

    const reload = vi.fn();
    requestDeploymentRefresh({ reload });
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).not.toHaveBeenCalled();
    form.remove();
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).toHaveBeenCalledOnce();
    expect(readDeploymentDraft("account-a", key)).toEqual({ summary: { from: "", to: "Draft note" } });
  });

  it("cannot reload during a submission, even without a dirty input", async () => {
    vi.useFakeTimers();
    const release = holdDeploymentSubmission();
    const reload = vi.fn();
    requestDeploymentRefresh({ reload });
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("rechecks for edits made during update preparation", async () => {
    vi.useFakeTimers();
    let dirty = false;
    const unregister = blockDeploymentRefreshWhile(() => dirty);
    const reload = vi.fn();
    const prepare = vi.fn(async () => { dirty = true; });
    requestDeploymentRefresh({ prepare, reload });
    await vi.advanceTimersByTimeAsync(1100);
    expect(prepare).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    unregister();
    await vi.advanceTimersByTimeAsync(1000);
    expect(prepare).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  // 2026-12-19: a hung navigator.serviceWorker.getRegistrations() / caches.keys() (WebKit standalone) never settled
  // prepare(), `applying` stayed true, and every later reload request returned early for the life of the tab.
  it("reloads even when update preparation never finishes", async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    requestDeploymentRefresh({ prepare: () => new Promise(() => {}), reload });
    await vi.advanceTimersByTimeAsync(PREPARE_TIMEOUT_MS - 100);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("still serves the next request after a preparation that hung", async () => {
    vi.useFakeTimers();
    const first = vi.fn();
    requestDeploymentRefresh({ prepare: () => new Promise(() => {}), reload: first });
    await vi.advanceTimersByTimeAsync(PREPARE_TIMEOUT_MS + 100);
    expect(first).toHaveBeenCalledOnce();
    const second = vi.fn();
    requestDeploymentRefresh({ prepare: () => new Promise(() => {}), reload: second, priority: 3 });
    await vi.advanceTimersByTimeAsync(PREPARE_TIMEOUT_MS + 100);
    expect(second).toHaveBeenCalledOnce();
  });

  it("reloads when preparation throws", async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    requestDeploymentRefresh({ prepare: async () => { throw new Error("caches unavailable"); }, reload });
    await vi.advanceTimersByTimeAsync(10);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("offers recovery and restores the matching field only when requested", async () => {
    setDeploymentDraftUser("account-a");
    installDeploymentDrafts();
    const form = document.createElement("form");
    form.id = "recover-test";
    const input = document.createElement("input");
    input.name = "summary";
    form.append(input);
    document.body.append(form);
    writeDeploymentDraft("account-a", `${window.location.pathname}:recover-test`, { summary: { from: "", to: "Saved note" } });
    input.focus();
    await vi.waitFor(() => expect(notification.message).toHaveBeenCalled());
    expect(input.value).toBe("");
    notification.message.mock.calls[0][1].action.onClick();
    expect(input.value).toBe("Saved note");
  });

  it("can discard a saved draft for one account without touching another", () => {
    writeDeploymentDraft("account-a", "planner:block", { title: "A" });
    writeDeploymentDraft("account-b", "planner:block", { title: "B" });
    writeDeploymentDraft("account-a", "planner:block", null);
    expect(readDeploymentDraft("account-a", "planner:block")).toBeNull();
    expect(readDeploymentDraft("account-b", "planner:block")).toEqual({ title: "B" });
  });
});
