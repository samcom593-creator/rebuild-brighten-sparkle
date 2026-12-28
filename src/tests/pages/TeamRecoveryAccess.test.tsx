import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import TeamRecovery from "@/pages/TeamRecovery";

const auth = vi.hoisted(() => ({ user: { id: "synthetic" }, isAdmin: false, isManager: false, rolesUnavailable: false, isLoading: false }));
const preview = vi.hoisted(() => ({ isPreviewing: false, effectiveRole: "agent" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => preview }));
vi.mock("@/pages/EthosCallSheet", () => ({ default: () => <div>Scoped sheet</div> }));
vi.mock("@/pages/InactiveAgents", () => ({ default: () => <div>Private queue</div> }));

const page = () => <MemoryRouter initialEntries={["/dashboard/team-recovery?tab=recovery"]}><TeamRecovery /></MemoryRouter>;
afterEach(() => {
  cleanup();
  Object.assign(auth, { isAdmin: false, isManager: false, rolesUnavailable: false, isLoading: false });
  preview.isPreviewing = false;
});

it.each(["agent", "preview", "pending", "unavailable"])("keeps the recovery queue unmounted for %s even via direct links", (mode) => {
  auth.isAdmin = mode !== "agent";
  preview.isPreviewing = mode === "preview";
  auth.isLoading = mode === "pending";
  auth.rolesUnavailable = mode === "unavailable";
  render(page());
  expect(screen.queryByText("Private queue")).toBeNull();
  expect(screen.queryByText("Recovery queue")).toBeNull();
  expect(screen.getByRole("tab", { name: "Call sheet" })).toHaveAttribute("aria-selected", "true");
});

it.each(["isManager", "isAdmin"] as const)("honors %s access and clears the queue when revoked", (role) => {
  auth[role] = true;
  const view = render(page());
  expect(screen.getByText("Private queue")).toBeInTheDocument();
  auth[role] = false;
  view.rerender(page());
  expect(screen.queryByText("Private queue")).toBeNull();
});
