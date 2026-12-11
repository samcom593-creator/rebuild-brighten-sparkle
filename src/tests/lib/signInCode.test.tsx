import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { AuthProvider } from "@/hooks/useAuth";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import * as signInCode from "@/lib/signInCode";

const { readCheck, deviceId } = await vi.importActual<typeof import("@/lib/signInCode")>("@/lib/signInCode");

describe("sign-in code module", () => {
  it("reads every server answer and refuses anything else", () => {
    expect(readCheck({ status: "verified" })).toEqual({ status: "verified" });
    expect(readCheck({ status: "not_required" })).toEqual({ status: "not_required" });
    expect(readCheck({ status: "code_required", challenge_id: "c1", sent_to: "jo••@x.com", location_label: "Phoenix, AZ" }))
      .toEqual({ status: "code_required", challengeId: "c1", sentTo: "jo••@x.com", locationLabel: "Phoenix, AZ" });
    expect(readCheck({ status: "rate_limited", retry_after_seconds: 900 })).toEqual({ status: "rate_limited", retryAfterSeconds: 900 });
    expect(() => readCheck({ status: "code_required" })).toThrow();
    expect(() => readCheck({})).toThrow();
  });

  it("keeps one device id per browser and replaces a tampered one", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const first = deviceId(storage);
    expect(first).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(deviceId(storage)).toBe(first);
    store.set("galaxy.device.v1", "<x>");
    expect(deviceId(storage)).not.toBe("<x>");
  });
});

describe("the workspace stays closed until the emailed code is entered", () => {
  const session = {
    user: { id: "agent-1", email: "agent@example.test", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
    access_token: "t", refresh_token: "r", expires_in: 3600, token_type: "bearer",
  };
  const reads: string[] = [];

  beforeEach(() => {
    reads.length = 0;
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session }, error: null } as never);
    vi.mocked(supabase.auth.onAuthStateChange).mockImplementation(() =>
      ({ data: { subscription: { id: "s", callback: () => {}, unsubscribe: vi.fn() } } }) as never);
    vi.mocked(supabase.rpc).mockReturnValue({ abortSignal: () => Promise.resolve({ data: true, error: null }) } as never);
    vi.mocked(supabase.from).mockImplementation((table: string) => {
      const chain = {
        select: vi.fn(() => chain), eq: vi.fn(() => chain), order: vi.fn(() => chain), limit: vi.fn(() => chain),
        abortSignal: vi.fn(() => chain),
        maybeSingle: vi.fn(async () => { reads.push(table); return { data: table === "agents" ? { account_mode: "agent" } : null, error: null }; }),
        then: (ok: (v: unknown) => unknown) => { reads.push(table); return Promise.resolve({ data: [{ role: "agent" }], error: null }).then(ok); },
      };
      return chain as never;
    });
  });

  it("shows the code screen instead of the page, rejects a wrong code, then opens on the right one", async () => {
    vi.mocked(signInCode.checkSignIn).mockResolvedValueOnce({
      status: "code_required", challengeId: "ch-1", sentTo: "ag•••@example.test", locationLabel: "Dallas, TX",
    });
    vi.mocked(signInCode.verifySignInCode)
      .mockResolvedValueOnce({ status: "wrong_code", attemptsLeft: 3 })
      .mockResolvedValueOnce({ status: "verified" });

    render(<MemoryRouter><AuthProvider><ProtectedRoute><p>Team CRM</p></ProtectedRoute></AuthProvider></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText(/Dallas, TX/)).toBeInTheDocument();
    expect(screen.getByText(/ag•••@example.test/)).toBeInTheDocument();
    expect(screen.queryByText("Team CRM")).not.toBeInTheDocument();
    expect(reads).not.toContain("user_roles");

    const input = screen.getByLabelText("Sign-in code");
    fireEvent.change(input, { target: { value: "111111" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That code didn't match. 3 tries left.");
    expect(screen.queryByText("Team CRM")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Sign-in code"), { target: { value: "482 913" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify and continue" }));
    await waitFor(() => expect(screen.getByText("Team CRM")).toBeInTheDocument());
    expect(vi.mocked(signInCode.verifySignInCode)).toHaveBeenLastCalledWith("ch-1", "482913");
    expect(reads).toContain("user_roles");
  });

  it("a trusted device in a known region goes straight in", async () => {
    vi.mocked(signInCode.checkSignIn).mockResolvedValueOnce({ status: "verified" });
    render(<MemoryRouter><AuthProvider><ProtectedRoute><p>Team CRM</p></ProtectedRoute></AuthProvider></MemoryRouter>);
    expect(await screen.findByText("Team CRM")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Check your email" })).not.toBeInTheDocument();
  });

  it("a failed check never opens the page", async () => {
    vi.mocked(signInCode.checkSignIn).mockRejectedValueOnce(new Error("offline"));
    render(<MemoryRouter><AuthProvider><ProtectedRoute><p>Team CRM</p></ProtectedRoute></AuthProvider></MemoryRouter>);
    expect(await screen.findByText("Account access couldn’t be checked")).toBeInTheDocument();
    expect(screen.queryByText("Team CRM")).not.toBeInTheDocument();
  });
});
