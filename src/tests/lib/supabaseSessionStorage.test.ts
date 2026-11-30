import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionStorageForAuth } from "@/integrations/supabase/sessionStorage";

const key = "sb-clock-test-auth-token";
const serverSeconds = Math.floor(Date.UTC(2026, 10, 30, 19) / 1000);
const expiry = serverSeconds + 3600;
const accessToken = `header.${btoa(JSON.stringify({ exp: expiry }))}.signature`;
const initialSession = {
  access_token: accessToken,
  expires_at: expiry,
  expires_in: 3600,
  refresh_token: "fixture-token",
  token_type: "bearer",
  user: { id: "fixture" },
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setClock(seconds: number) {
  vi.spyOn(Date, "now").mockReturnValue(seconds * 1000);
}

function serveClock(seconds = serverSeconds) {
  const fetchClock = vi.fn(async () => new Response(null, {
    headers: { Date: new Date(seconds * 1000).toUTCString() },
  }));
  vi.stubGlobal("fetch", fetchClock);
  return fetchClock;
}

describe("Supabase session clock", () => {
  it("keeps a fresh signed-in session even when the device is 65 minutes fast", async () => {
    setClock(serverSeconds + 65 * 60);
    const fetchClock = serveClock();
    const storage = sessionStorageForAuth(localStorage, key);
    const authFetch = vi.fn(async () => Response.json(initialSession));
    const client = createClient("https://clock-test.example.invalid", "test-key", {
      auth: { storage, storageKey: key, autoRefreshToken: false },
      global: { fetch: authFetch },
    });

    const signIn = await client.auth.signInWithPassword({ email: "test@example.invalid", password: "fixture" });
    expect(signIn.error).toBeNull();
    for (let index = 0; index < 4; index++) {
      const { data, error } = await client.auth.getSession();
      expect(error).toBeNull();
      expect(data.session?.access_token).toBe(accessToken);
    }

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(fetchClock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(key)!).expires_at).toBe(expiry);
  });

  it("keeps the canonical expiry on SDK writes and handles a mid-session clock correction", async () => {
    setClock(serverSeconds + 65 * 60);
    serveClock();
    const storage = sessionStorageForAuth(localStorage, key);
    storage.setItem(key, JSON.stringify(initialSession));
    const translated = (await storage.getItem(key))!;
    expect(JSON.parse(translated).expires_at).toBeGreaterThan(expiry);
    storage.setItem(key, translated);
    setClock(serverSeconds);
    expect(JSON.parse((await storage.getItem(key))!).expires_at).toBe(expiry);
  });

  it("does not restore a session removed while the server clock request is pending", async () => {
    setClock(serverSeconds + 65 * 60);
    serveClock();
    const storage = sessionStorageForAuth(localStorage, key);
    storage.setItem(key, JSON.stringify(initialSession));
    const reading = storage.getItem(key);
    storage.removeItem(key);
    await expect(reading).resolves.toBeNull();
  });

  it("uses server time when a slow device overestimates the remaining lifetime", async () => {
    setClock(serverSeconds - 65 * 60);
    const fetchClock = serveClock(expiry + 60);
    const storage = sessionStorageForAuth(localStorage, key);
    storage.setItem(key, JSON.stringify(initialSession));
    const restored = JSON.parse((await storage.getItem(key))!);
    expect(restored.expires_at).toBeLessThan(Date.now() / 1000);
    expect(fetchClock).toHaveBeenCalledTimes(1);
  });

  it("keeps an expired JWT expired and leaves an ordinary fresh session on the fast path", async () => {
    setClock(serverSeconds);
    const fetchClock = serveClock(expiry + 60);
    const storage = sessionStorageForAuth(localStorage, key);
    storage.setItem(key, JSON.stringify(initialSession));
    expect(JSON.parse((await storage.getItem(key))!).expires_at).toBe(expiry);
    expect(fetchClock).not.toHaveBeenCalled();
    setClock(expiry + 65 * 60);
    expect(JSON.parse((await storage.getItem(key))!).expires_at).toBeLessThan(Date.now() / 1000);
    expect(fetchClock).toHaveBeenCalledTimes(1);
  });
});
