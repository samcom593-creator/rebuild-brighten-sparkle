import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceOnboarding } from "@/components/onboarding/WorkspaceOnboarding";
import { readOrientation } from "@/lib/orientationProgress";

const { application, retryRoles, signOut } = vi.hoisted(() => ({ application: vi.fn(), retryRoles: vi.fn(), signOut: vi.fn() }));
vi.mock("@/components/course/RequiredSalesCourse", () => ({ RequiredSalesCourse: ({ onComplete }: { onComplete: () => void }) => <button onClick={onComplete}>Fixture finish sixth lesson</button> }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: application } }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "test-hire", email: "hire@example.test" }, workspacePending: true, retryRoles, signOut,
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


it("shows required sales lessons after role orientation and rechecks admission on the sixth pass", async () => {
  vi.mocked(readOrientation).mockResolvedValue({ film: null, track: "licensed", position: 0, orientation_complete: true, sales_complete: false, workspace_eligible: true, admitted: false });
  openWorkspace();
  expect(await screen.findByRole("heading", { name: "Free sales course" })).toBeVisible();
  expect(application).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(signOut).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Fixture finish sixth lesson" }));
  expect(retryRoles).toHaveBeenCalledOnce();
});

it("keeps an unapproved applicant in their application status after the whole course", async () => {
  vi.mocked(readOrientation).mockResolvedValue({ film: null, track: "unlicensed", position: 0, orientation_complete: true, sales_complete: true, workspace_eligible: false, admitted: false });
  application.mockResolvedValue({ data: [], error: null });
  openWorkspace();
  expect(await screen.findByText(/All required training is complete/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Check workspace access" })).toBeNull();
  expect(retryRoles).not.toHaveBeenCalled();
});

it("lets a new agent leave the voluntary onboarding guide without watching the video", async () => {
  vi.mocked(readOrientation).mockResolvedValue({ film: "field-guide", track: "licensed", position: 12,
    admitted: true, training_required: true });
  openWorkspace();
  expect(await screen.findByRole("heading", { name: "Your first Galaxy shift" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Back Home" })).toHaveAttribute("href", "/dashboard");
  expect(retryRoles).not.toHaveBeenCalled();
});

it("offers experienced agents voluntary review without replaying required onboarding", async () => {
  vi.mocked(readOrientation).mockResolvedValue({ film: null, track: "licensed", position: 0,
    admitted: true, training_required: false, orientation_complete: false, sales_complete: false });
  openWorkspace();
  expect(await screen.findByRole("heading", { name: "Review training when you need it" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open training library" })).toHaveAttribute("href", "/dashboard/training/library");
  expect(retryRoles).not.toHaveBeenCalled();
});
