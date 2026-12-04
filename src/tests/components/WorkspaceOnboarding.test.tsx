import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceOnboarding } from "@/components/onboarding/WorkspaceOnboarding";
import { readOrientation } from "@/lib/orientationProgress";

const { application, retryRoles } = vi.hoisted(() => ({ application: vi.fn(), retryRoles: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: application } }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "test-hire", email: "hire@example.test" }, workspacePending: true, retryRoles,
  }),
}));
vi.mock("@/lib/orientationProgress", async (original) => ({
  ...await original<typeof import("@/lib/orientationProgress")>(), readOrientation: vi.fn(),
}));

function openWorkspace() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  render(<MemoryRouter><QueryClientProvider client={client}><WorkspaceOnboarding /></QueryClientProvider></MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readOrientation).mockRejectedValue(new Error("Orientation is unavailable"));
});

it("keeps the applicant's status accessible during rollout and opens the required film on retry", async () => {
  application.mockResolvedValue({ data: [{ id: "app-1", first_name: "Taylor", status: "hired",
    license_status: "licensed", created_at: "2026-12-03T10:00:00Z" }], error: null });
  openWorkspace();
  expect(await screen.findByRole("link", { name: "Open my status" })).toHaveAttribute("href", "/status/app-1");
  vi.mocked(readOrientation).mockResolvedValue({ film: "field-guide", track: "licensed", position: 12 });
  fireEvent.click(screen.getByRole("button", { name: "Retry progress check" }));
  expect(await screen.findByRole("heading", { name: "Your first Galaxy shift" })).toBeVisible();
  expect(retryRoles).not.toHaveBeenCalled();
});

it("offers recovery when the application read fails without telling an existing applicant to reapply", async () => {
  application.mockResolvedValue({ data: null, error: new Error("Temporarily unavailable") });
  openWorkspace();
  const retry = await screen.findByRole("button", { name: "Retry application status" });
  expect(screen.queryByRole("link", { name: "Apply now" })).toBeNull();
  application.mockResolvedValue({ data: [], error: null });
  fireEvent.click(retry);
  expect(await screen.findByRole("link", { name: "Apply now" })).toBeVisible();
  expect(retryRoles).not.toHaveBeenCalled();
});
