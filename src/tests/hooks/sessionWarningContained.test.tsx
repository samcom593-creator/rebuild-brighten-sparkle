import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { supabase } from "@/integrations/supabase/client";
import { AuthProvider } from "@/hooks/useAuth";

// The warning sits above every page in AuthProvider. On 2026-12-17 its file was gone after a site update and three
// people, two of them on the dialer, had the whole app replaced by one dialog that could not load.
const { shown } = vi.hoisted(() => ({ shown: vi.fn() }));
vi.mock("@/shared/auth/useIdleSession", () => ({
  useIdleSession: () => ({ showWarning: true, secondsRemaining: 60, extendSession: vi.fn() }),
}));
vi.mock("@/shared/auth/SessionWarningDialog", () => ({
  SessionWarningDialog: () => {
    shown();
    throw new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/SessionWarningDialog.js");
  },
}));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
  vi.mocked(supabase.auth.onAuthStateChange).mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

it("a session warning that cannot load leaves the app on screen", async () => {
  render(<AuthProvider><p>the app</p></AuthProvider>);
  await waitFor(() => expect(shown).toHaveBeenCalled());
  expect(screen.getByText("the app")).toBeInTheDocument();
});
