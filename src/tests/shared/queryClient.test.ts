import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { queryClient, serializeQueryKey, isExpectedRefusal } from "@/shared/api/queryClient";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  session: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("@/shared/ui/lazyToast", () => ({ toast: { error: mocks.toast } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.session }, from: mocks.from },
}));

// Exercise the installed retry policy, including the exception for rate limits.
function smartRetry(count: number, error: unknown) {
  const retry = queryClient.getDefaultOptions().queries?.retry;
  if (typeof retry !== "function") throw new Error("Missing retry policy");
  return retry(count, error as Error);
}

describe("smartRetry", () => {
  it("never retries after failureCount reaches 2", () => {
    expect(smartRetry(2, {})).toBe(false);
    expect(smartRetry(3, {})).toBe(false);
  });

  it("does not retry on 400 Bad Request", () => {
    expect(smartRetry(0, { status: 400 })).toBe(false);
  });

  it("does not retry on 401 Unauthorized", () => {
    expect(smartRetry(0, { status: 401 })).toBe(false);
  });

  it("does not retry on 403 Forbidden", () => {
    expect(smartRetry(0, { status: 403 })).toBe(false);
  });

  it("does not retry on 404 Not Found", () => {
    expect(smartRetry(0, { status: 404 })).toBe(false);
  });

  it("does not retry on 422 Unprocessable Entity", () => {
    expect(smartRetry(0, { status: 422 })).toBe(false);
  });

  it("retries on 500 Internal Server Error (first failure)", () => {
    expect(smartRetry(0, { status: 500 })).toBe(true);
  });

  it("retries on 503 Service Unavailable (first failure)", () => {
    expect(smartRetry(0, { status: 503 })).toBe(true);
  });

  it("retries on 500 on second attempt but stops at third", () => {
    expect(smartRetry(1, { status: 500 })).toBe(true);
    expect(smartRetry(2, { status: 500 })).toBe(false);
  });

  it("retries on network error with no status (first failure)", () => {
    expect(smartRetry(0, new Error("Network error"))).toBe(true);
  });

  it("respects statusCode alias (some SDKs use statusCode not status)", () => {
    expect(smartRetry(0, { statusCode: 400 })).toBe(false);
    expect(smartRetry(0, { statusCode: 500 })).toBe(true);
  });

  it("limits retries on 429 to two", () => {
    expect(smartRetry(0, { status: 429 })).toBe(true);
    expect(smartRetry(2, { status: 429 })).toBe(false);
  });
});

describe("QueryClient error handling", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ data: { session: { user: { id: "fixture" } } } });
    mocks.from.mockReturnValue({ insert: mocks.insert });
    mocks.insert.mockResolvedValue({ error: null });
  });
  afterEach(() => queryClient.clear());

  async function failQuery(error: unknown) {
    await expect(queryClient.fetchQuery({
      queryKey: ["fixture", "summary"], retry: false,
      queryFn: async () => { throw error; },
    })).rejects.toBe(error);
    await vi.waitFor(() => expect(mocks.session).toHaveBeenCalledOnce());
  }

  async function failMutation(silent: boolean, status = 500) {
    const error = Object.assign(new Error("internal database details"), { status });
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: ["fixture", "save"], meta: { silent },
      mutationFn: async () => { throw error; },
    });
    await expect(mutation.execute(undefined)).rejects.toBe(error);
    await vi.waitFor(() => expect(mocks.insert).toHaveBeenCalledOnce());
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ function_name: "client:mutation:fixture:save" }));
  }

  it.each([[401, "Sign in"], [403, "access"], [409, "Refresh"], [429, "Wait"], [500, "confirm"]] as const)(
    "shows safe guidance for %i without exposing diagnostics", async (status, hint) => {
      await failMutation(false, status);
      expect(mocks.toast).toHaveBeenCalledOnce();
      expect(mocks.toast).toHaveBeenCalledWith("Action failed", { description: expect.stringContaining(hint) });
      expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain("internal database details");
    },
  );

  it("logs a silent mutation without a duplicate toast", async () => {
    await failMutation(true);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("logs the actual query key and stack", async () => {
    const error = new Error("synthetic");
    await failQuery(error);
    expect(mocks.from).toHaveBeenCalledWith("function_errors");
    expect(mocks.insert).toHaveBeenCalledWith({
      function_name: "client:query:fixture:summary", error_message: "synthetic", error_stack: error.stack,
    });
  });

  it("uses a null stack for plain server errors", async () => {
    await failQuery({ message: "synthetic" });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ error_stack: null }));
  });

  it("does not replace the original failure if logging rejects", async () => {
    mocks.insert.mockRejectedValueOnce(new Error("log unavailable"));
    await failQuery(new Error("original"));
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it.each([
    new Error("Your leads are paused. Message Sam to get them resumed."),
    new Error("Your leads are paused. Get on camera in the Discord room and message Sam."),
    { code: "P0001", message: "Your leads are paused. Get on camera in the Discord room and message Sam." },
    { code: "22023", message: "No assignable leads remain for these filters. Refresh the preview." },
  ])("does not log expected refusals as errors", async (error) => {
    await expect(queryClient.fetchQuery({
      queryKey: ["lead-pool", "marketing"], retry: false,
      queryFn: async () => { throw error; },
    })).rejects.toBe(error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it.each([
    new Error("Log a result for Example before you open your next lead."),
    { code: "P0001", message: "Log a result for Example before you open your next lead.", details: "private-id" },
  ])("keeps a named pending result on the card and out of diagnostics", async (error) => {
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: ["my-leads", "reveal"], meta: { silent: true },
      mutationFn: async () => { throw error; },
    });
    await expect(mutation.execute(undefined)).rejects.toBe(error);
    expect(mocks.session).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("still logs a different lead error", async () => {
    await failQuery(new Error("statement timeout while counting leads"));
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it("matches only the stable start of a refusal", () => {
    expect(isExpectedRefusal("Your leads are paused. anything")).toBe(true);
    expect(isExpectedRefusal("P0001 | No assignable leads remain for these filters.")).toBe(true);
    expect(isExpectedRefusal("Error: Your leads are paused")).toBe(false);
    expect(isExpectedRefusal("New leads are paused for review.")).toBe(false);
  });

  it("skips anonymous telemetry writes", async () => {
    mocks.session.mockResolvedValue({ data: { session: null } });
    await failQuery(new Error("anonymous"));
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

// ── serializeQueryKey (MP-LEAD-MANAGER-15) ─────────────────────────────────────
// function_errors.function_name is `client:query:<key>`. Array.join wrote
// "[object Object]" for object key parts, so every lead-pool error row on
// 2026-11-09 lost the filters that reproduced the statement timeout.


describe("serializeQueryKey (what the error sink can read back)", () => {
  it("joins scalar parts with ':' exactly as before", () => {
    expect(serializeQueryKey(["lead-bundles-recent"])).toBe("lead-bundles-recent");
    expect(serializeQueryKey(["region-peer-top5", "ce84cf2d", 5, true])).toBe("region-peer-top5:ce84cf2d:5:true");
  });

  it("serializes object parts as JSON instead of [object Object]", () => {
    const key = serializeQueryKey(["lead-pool", "marketing", { states: ["TX"], tiers: ["A"] }]);
    expect(key).toBe('lead-pool:marketing:{"states":["TX"],"tiers":["A"]}');
    expect(key).not.toContain("[object Object]");
  });

  it("keeps null/undefined parts readable and never throws", () => {
    expect(serializeQueryKey(["x", null, undefined])).toBe("x:null:undefined");
    const circular: Record<string, unknown> = {}; circular.self = circular;
    expect(() => serializeQueryKey(["x", circular])).not.toThrow();
  });

  it("caps the key so a huge filter object cannot blow out the column", () => {
    const big = { ids: Array.from({ length: 500 }, (_, i) => `id-${i}`) };
    expect(serializeQueryKey(["lead-pool", big]).length).toBeLessThanOrEqual(200);
  });

  it("accepts a non-array key", () => {
    expect(serializeQueryKey("plain")).toBe("plain");
  });
});
