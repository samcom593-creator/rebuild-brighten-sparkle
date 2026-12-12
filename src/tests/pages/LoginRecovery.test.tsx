import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Login from "@/pages/Login";
import { SignInEmailSettings } from "@/components/dashboard/SignInEmailSettings";

const { requestPasswordReset, signInWithPassword, updateUser } = vi.hoisted(() => ({
  requestPasswordReset: vi.fn(),
  signInWithPassword: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock("@/lib/accountRecovery", () => ({
  ACCOUNT_SECURITY_PATH: "/dashboard/settings/security",
  requestPasswordReset,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signInWithPassword, updateUser } },
}));
vi.mock("@/hooks/useSoundEffects", () => ({ useSoundEffects: () => ({ playSound: vi.fn() }) }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "agent", email: "current@example.com" } }),
}));

function renderLogin(path = "/login") {
  return render(<MemoryRouter initialEntries={[path]}><Login /></MemoryRouter>);
}

describe("account recovery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requestPasswordReset.mockResolvedValue(undefined);
    updateUser.mockResolvedValue({ error: null });
  });

  it("requests a reset from an empty sign-in page without trying to sign in", async () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    const recovery = within(screen.getByRole("dialog", { name: "Reset your password" }));
    fireEvent.click(recovery.getByRole("button", { name: "Email me a reset link" }));
    expect(recovery.getByRole("alert")).toHaveTextContent("Enter a valid email");
    expect(requestPasswordReset).not.toHaveBeenCalled();

    fireEvent.change(recovery.getByLabelText("Sign-in email"), { target: { value: "agent@example.com" } });
    fireEvent.click(recovery.getByRole("button", { name: "Email me a reset link" }));
    expect(await recovery.findByRole("status")).toHaveTextContent("If an account matches");
    expect(requestPasswordReset).toHaveBeenCalledExactlyOnceWith("agent@example.com");
    expect(signInWithPassword).not.toHaveBeenCalled();
    fireEvent.click(recovery.getByRole("button", { name: "Try a different email" }));
    expect(recovery.getByLabelText("Sign-in email")).toBeVisible();
  });

  it("opens recovery from an expired link and surfaces a retryable refusal", async () => {
    requestPasswordReset.mockRejectedValueOnce(new Error("Too many requests."));
    renderLogin("/login?recover=1");
    const recovery = within(screen.getByRole("dialog", { name: "Reset your password" }));
    fireEvent.change(recovery.getByLabelText("Sign-in email"), { target: { value: "agent@example.com" } });
    fireEvent.click(recovery.getByRole("button", { name: "Email me a reset link" }));
    expect(await recovery.findByRole("alert")).toHaveTextContent("Too many requests.");
    expect(recovery.getByRole("button", { name: "Email me a reset link" })).toBeEnabled();
  });

  it("requests confirmation on the agent's own email and keeps showing the current sign-in email", async () => {
    render(<SignInEmailSettings />);
    fireEvent.change(screen.getByLabelText("New email address"), { target: { value: "NEW@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Request email change" }));
    expect(await screen.findByRole("status")).toHaveTextContent("both current@example.com and new@example.com");
    expect(updateUser).toHaveBeenCalledExactlyOnceWith(
      { email: "new@example.com" },
      { emailRedirectTo: expect.stringMatching(/\/dashboard\/settings\/security$/) },
    );
    expect(screen.getByText(/^Current email/)).toHaveTextContent("current@example.com");
  });
});
