/**
 * /join/:token, the page a Refer a recruit link opens (OVERHAUL-1, 2026-10-29). A link made as
 * Licensed or Not licensed yet shows that path instead of a toggle that would not count (the
 * server reads the path from the claimed row), and a permanent link prints no expiry date.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import JoinLink from "@/pages/JoinLink";
// Pre-cast for vi.mocked: the generated Functions union (900+ RPCs) trips TS2589 otherwise.
type SbRpcFnForMock = (fn: string, args?: Record<string, unknown>) => {
  abortSignal: (signal: AbortSignal) => Promise<unknown>;
};
const mockRpc = vi.mocked(supabase.rpc as unknown as SbRpcFnForMock);
const mockPrefill = (result: unknown) => ({ abortSignal: () => Promise.resolve(result) });

function renderJoin() {
  return render(
    <MemoryRouter initialEntries={["/join/tok-123456789"]}>
      <Routes>
        <Route path="/join/:token" element={<JoinLink />} />
        <Route path="/get-licensed" element={<p>Licensing steps</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const prefill = (over: Record<string, unknown>) => ({
  data: {
    ok: true, kind: "join", expires_at: null, permanent: true,
    prefill: { full_name: "Test Prospect", phone: "6025550199", email: "prospect@example.test", state: null, license_status: "unlicensed", license_status_locked: true },
    ...over,
  },
  error: null,
});

beforeEach(() => {
  // The recipient's own toggle is a Radix Switch, which measures itself with ResizeObserver.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mockRpc.mockReset();
  vi.mocked(supabase.functions.invoke).mockReset();
  vi.mocked(supabase.functions.invoke).mockResolvedValue({ data: { ok: true, kind: "join", application_id: "app-1", licensed: false }, error: null } as never);
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("JoinLink", () => {
  it("offers a retry when the check stalls, then accepts a definitive answer", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    mockRpc.mockReturnValueOnce({ abortSignal: (current) => {
      signal = current;
      return new Promise(() => {});
    } }).mockReturnValueOnce(mockPrefill({ data: { ok: false, reason: "invite_revoked" }, error: null }));
    renderJoin();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("heading", { name: "This link could not be checked" })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry link check" })));
    expect(screen.getByRole("heading", { name: "This link was revoked." })).toBeInTheDocument();
  });

  it("shows the license path the link was made with, not a toggle, and sends it", async () => {
    mockRpc.mockReturnValue(mockPrefill(prefill({})));
    renderJoin();
    expect(await screen.findByTestId("join-license-locked")).toHaveTextContent("Not licensed yet");
    expect(screen.queryByTestId("join-licensed-toggle")).toBeNull();
    // A permanent link names no expiry.
    expect(screen.queryByText(/expires/)).toBeNull();
    fireEvent.click(screen.getByTestId("join-submit"));
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(1));
    const [fn, opts] = vi.mocked(supabase.functions.invoke).mock.calls[0] as [string, { body: Record<string, unknown> }];
    expect(fn).toBe("consume-invite-token");
    expect(opts.body).toMatchObject({ token: "tok-123456789", licensed: false, email: "prospect@example.test" });
  });

  it("pressing Join early names what is missing and sends nothing", async () => {
    mockRpc.mockReturnValue(mockPrefill(prefill({ prefill: { full_name: "Test Prospect", phone: null, email: null } })));
    renderJoin();
    fireEvent.click(await screen.findByTestId("join-submit"));
    expect(screen.getByTestId("invite-missing")).toHaveTextContent("10-digit phone number");
    expect(screen.getByLabelText("Phone")).toHaveFocus();
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
  });

  it("a link made as Licensed sends licensed", async () => {
    mockRpc.mockReturnValue(mockPrefill(prefill({ prefill: { full_name: "Lic Ensed", phone: "6025550198", email: "lic@example.test", license_status: "licensed", license_status_locked: true } })));
    renderJoin();
    expect(await screen.findByTestId("join-license-locked")).toHaveTextContent("Licensed agent");
    fireEvent.click(screen.getByTestId("join-submit"));
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(1));
    expect((vi.mocked(supabase.functions.invoke).mock.calls[0][1] as { body: Record<string, unknown> }).body.licensed).toBe(true);
  });

  it("an open link (no license picked) keeps the recipient's own toggle, and a temporary one names its date", async () => {
    mockRpc.mockReturnValue(mockPrefill(prefill({
      expires_at: "2026-11-04T15:00:00Z", permanent: false,
      prefill: { full_name: null, phone: null, email: null, license_status: null, license_status_locked: false },
    })));
    renderJoin();
    expect(await screen.findByTestId("join-licensed-toggle")).toBeInTheDocument();
    expect(screen.queryByTestId("join-license-locked")).toBeNull();
    expect(screen.getByText(/expires/)).toBeInTheDocument();
  });
});
