import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), updateUser: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));

import ResetPassword from "@/pages/ResetPassword";
import { clearPasswordRecovery, trackPasswordRecovery } from "@/lib/passwordRecoverySession";

const session = (id: string) => ({ user: { id } }) as Session;

function openReset() {
  render(<MemoryRouter><ResetPassword /></MemoryRouter>);
}

function enterPassword() {
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "test-passphrase" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "test-passphrase" } });
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));
}

beforeEach(() => {
  clearPasswordRecovery();
  auth.getSession.mockReset().mockResolvedValue({ data: { session: session("test-user") } });
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
});

afterEach(() => vi.useRealTimers());

describe("reset password recovery", () => {
  it("requires a local verified recovery callback even with an ordinary session", () => {
    vi.useFakeTimers();
    trackPasswordRecovery(false, "PASSWORD_RECOVERY", session("test-user"));
    trackPasswordRecovery(true, "SIGNED_IN", session("test-user"));
    openReset();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText(/reset link is invalid or expired/)).toBeInTheDocument();
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("accepts the verified recovery account even when the event precedes the page mount", async () => {
    trackPasswordRecovery(true, "PASSWORD_RECOVERY", session("test-user"));
    openReset();
    enterPassword();
    expect(await screen.findByText(/Password updated/)).toBeInTheDocument();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "test-passphrase" });
  });

  it("refuses to update if the account has changed before submit", async () => {
    trackPasswordRecovery(true, "PASSWORD_RECOVERY", session("test-user"));
    auth.getSession.mockResolvedValueOnce({ data: { session: session("other-user") } });
    openReset();
    enterPassword();
    await waitFor(() => expect(screen.getByText(/reset link is invalid or expired/)).toBeInTheDocument());
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
});
