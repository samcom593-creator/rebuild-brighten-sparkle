/**
 * A signed-in person must never be told to sign in again while their refresh token is good.
 *
 * In the 7 days to 2026-12-25 function_errors held 13 "JWT expired" reads from tabs that had
 * just woken up. Each one put "Your session has expired. Sign in again" on a working session.
 * boundedFetch now refreshes once and sends the same request once more.
 *
 * The cases that must stay FALSE matter as much: a real 401 is returned as it came, a failed
 * refresh is not retried in a loop, and auth requests are never touched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const REST = "https://xrzweoneiieddzxogewk.supabase.co/rest/v1/rpc/galaxy_checkin_today";
const refreshSession = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { refreshSession: () => refreshSession() } } }));

import { boundedFetch, resetExpiredTokenRefreshForTests } from "@/integrations/supabase/boundedFetch";

const expired = () => new Response(JSON.stringify({ code: "PGRST303", message: "JWT expired" }), { status: 401 });
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const init = (): RequestInit => ({ method: "POST", headers: { Authorization: "Bearer old", apikey: "k" }, body: "{}" });
const network = vi.fn();

beforeEach(() => {
  resetExpiredTokenRefreshForTests();
  refreshSession.mockReset();
  network.mockReset();
  vi.stubGlobal("fetch", network);
});
afterEach(() => vi.unstubAllGlobals());

describe("boundedFetch when the server says the token expired", () => {
  it("refreshes once and sends the same request again with the new token", async () => {
    network.mockResolvedValueOnce(expired()).mockResolvedValueOnce(ok());
    refreshSession.mockResolvedValue({ data: { session: { access_token: "new" } }, error: null });
    const response = await boundedFetch(REST, init());
    expect(response.status).toBe(200);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledTimes(2);
    const resent = network.mock.calls[1][1] as RequestInit;
    expect(new Headers(resent.headers).get("Authorization")).toBe("Bearer new");
    expect(new Headers(resent.headers).get("apikey")).toBe("k");
    expect(resent.body).toBe("{}");
    expect(resent.method).toBe("POST");
  });

  it("shares one refresh between requests that fail together", async () => {
    network.mockImplementation(async (_url: string, sent: RequestInit) =>
      new Headers(sent.headers).get("Authorization") === "Bearer new" ? ok() : expired());
    refreshSession.mockResolvedValue({ data: { session: { access_token: "new" } }, error: null });
    const responses = await Promise.all([boundedFetch(REST, init()), boundedFetch(REST, init()), boundedFetch(REST, init())]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it("returns the original 401 when the refresh fails, and does not refresh again straight away", async () => {
    network.mockResolvedValue(expired());
    refreshSession.mockResolvedValue({ data: { session: null }, error: new Error("refresh token revoked") });
    expect((await boundedFetch(REST, init())).status).toBe(401);
    expect((await boundedFetch(REST, init())).status).toBe(401);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("leaves a 401 that is not an expired token alone", async () => {
    network.mockResolvedValueOnce(new Response(JSON.stringify({ message: "permission denied" }), { status: 401 }));
    expect((await boundedFetch(REST, init())).status).toBe(401);
    expect(refreshSession).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("never touches sign-in requests", async () => {
    network.mockResolvedValueOnce(expired());
    const response = await boundedFetch("https://xrzweoneiieddzxogewk.supabase.co/auth/v1/token?grant_type=refresh_token", init());
    expect(response.status).toBe(401);
    expect(refreshSession).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("does not resend a request the page already cancelled", async () => {
    const controller = new AbortController();
    network.mockImplementationOnce(async () => { controller.abort(); return expired(); });
    const response = await boundedFetch(REST, { ...init(), signal: controller.signal });
    expect(response.status).toBe(401);
    expect(refreshSession).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
  });
});
