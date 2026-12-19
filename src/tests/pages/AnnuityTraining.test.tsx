/**
 * Annuity Training (/dashboard/training/annuities).
 *
 * Pinned (Sam, 2026-12-18): agents never see comp, commission or chargeback rates, no worked
 * commission example, no "chargebacks are HARSH" framing, and no text that points at a route
 * that does not exist. Leaders (admin / manager) keep one number-free comp note.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authState, previewState } = vi.hoisted(() => ({
  authState: { isAdmin: false, isManager: false },
  previewState: { isPreviewing: false, previewRole: null as string | null },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => authState }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => previewState }));
vi.mock("@/components/training/TrainingWorkspaceNav", () => ({ TrainingWorkspaceNav: () => null }));

import AnnuityTraining from "@/pages/AnnuityTraining";

const SOURCE = readFileSync(resolve(__dirname, "../../pages/AnnuityTraining.tsx"), "utf8");

function renderPage() {
  return render(<MemoryRouter><AnnuityTraining /></MemoryRouter>);
}

function openModule4() {
  fireEvent.click(screen.getByRole("button", { name: /Module 4/ }));
}

beforeEach(() => {
  authState.isAdmin = false;
  authState.isManager = false;
  previewState.isPreviewing = false;
  previewState.previewRole = null;
});

describe("Annuity Training copy", () => {
  it("source carries no comp rates, worked commission math, loss framing, or dead route", () => {
    expect(SOURCE).not.toMatch(/\d+\s*-\s*\d+%\s*commission/i);
    expect(SOURCE).not.toMatch(/at \d+% commission/i);
    expect(SOURCE).not.toMatch(/you earn \$/i);
    expect(SOURCE).not.toMatch(/chargebacks are HARSH/i);
    expect(SOURCE).not.toMatch(/chargeback window/i);
    expect(SOURCE).not.toMatch(/0% renewal/i);
    expect(SOURCE).not.toMatch(/claw back your commission/i);
    expect(SOURCE).not.toContain("/dashboard/commission-grids");
    expect(SOURCE).not.toMatch(/AgentLink|ReadyMode|Quoter/);
    expect(SOURCE).not.toContain("—");
  });

  it("an agent reads Module 4 with no percentages, dollar math, or leader note", () => {
    renderPage();
    openModule4();
    expect(screen.getByRole("heading", { name: "Module 4 · Business That Stays" })).toBeInTheDocument();
    const body = document.body.textContent ?? "";
    expect(body).not.toMatch(/\d\s*%/);
    expect(body).not.toMatch(/\$\d/);
    expect(body).not.toMatch(/commission-grids/);
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
  });

  it("an admin or manager sees the number-free comp note on Module 4 only", () => {
    authState.isManager = true;
    renderPage();
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
    openModule4();
    expect(screen.getByText("Leader note: comp")).toBeInTheDocument();
    const note = screen.getByText("Leader note: comp").parentElement?.textContent ?? "";
    expect(note).not.toMatch(/\d/);
  });

  it("Sam previewing as an agent sees the agent page", () => {
    authState.isAdmin = true;
    previewState.isPreviewing = true;
    previewState.previewRole = "agent";
    renderPage();
    openModule4();
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
  });
});
