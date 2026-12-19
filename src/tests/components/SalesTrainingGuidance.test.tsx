import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadAccessStatus } from "@/integrations/supabase/workflow-rpcs";
import type { ProducerWorkspace } from "@/lib/producerWorkspace";
import { producerWorkspaceFixture } from "@/tests/helpers/producerWorkspaceFixture";

const facts = vi.hoisted(() => ({
  access: { data: undefined as LeadAccessStatus | undefined, isPending: false, isError: false },
  plan: { data: undefined as ProducerWorkspace | undefined, isError: false },
  goal: { data: null as number | null, isError: false },
}));
vi.mock("@/hooks/useLeadAccess", () => ({ useLeadAccess: () => facts.access }));
vi.mock("@/hooks/useProducerWorkspace", () => ({ useProducerWorkspace: () => facts.plan, useRecordedProductionGoal: () => facts.goal }));
import { SalesTrainingGuidance } from "@/components/dashboard/SalesTrainingGuidance";

const open = () => render(<MemoryRouter><SalesTrainingGuidance agentId="producer-a" /></MemoryRouter>);
beforeEach(() => {
  // The server's answer since 2026-12-09: Leads are open and nothing is "required".
  facts.access = { isPending: false, isError: false, data: { allowed: true, workspace_eligible: true,
    license_verified: true, license_required: false, course_complete: false, course_required: false,
    course_passed_count: 3, has_recorded_sale: false } };
  facts.plan = { isError: false, data: undefined };
  facts.goal = { isError: false, data: null };
});

describe("Home sales-training guidance", () => {
  it("still coaches an agent with no sale through the saved lessons now that Leads never waits on them", () => {
    open();
    expect(screen.getByRole("heading", { name: "Build toward your first sale" })).toBeVisible();
    expect(screen.getByText(/3 of 6 sales lessons passed/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Continue sales training" })).toHaveAttribute("href", "/dashboard/training/sales-course");
    expect(screen.getByRole("link", { name: "Onboarding guide" })).toHaveAttribute("href", "/dashboard/onboarding");
  });

  it("offers a review after real course completion without asking for another pass", () => {
    Object.assign(facts.access.data!, { allowed: true, course_complete: true, course_passed_count: 6 });
    open();
    expect(screen.getByText(/Your sales course is complete/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Review sales training" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Continue sales training" })).toBeNull();
  });

  it("never judges a producer who already sold: no pace trigger, no behind or no-sale copy", () => {
    Object.assign(facts.access.data!, { allowed: true, has_recorded_sale: true, course_required: false });
    facts.plan.data = { ...producerWorkspaceFixture(), target_source: "assigned_personal_goal", production_ap: 100 };
    facts.goal.data = 20000;
    const { container } = open();
    expect(container).toBeEmptyDOMElement();
  });

  it("never prints a zero lesson count for a brand-new agent", () => {
    Object.assign(facts.access.data!, { course_passed_count: 0 });
    open();
    expect(screen.getByRole("heading", { name: "Build toward your first sale" })).toBeVisible();
    expect(screen.queryByText(/0 of 6/)).toBeNull();
  });

  it("keeps shame copy out of the source for good", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/SalesTrainingGuidance.tsx"), "utf8");
    for (const banned of ["Behind pace", "behind your", "back on pace", "No sale is recorded", "producerPace"]) {
      expect(src).not.toContain(banned);
    }
  });

  it("never treats unavailable sale or pace data as poor performance", () => {
    facts.access.data = undefined;
    facts.access.isError = true;
    facts.plan.data = producerWorkspaceFixture();
    const { container, rerender } = open();
    expect(container).toBeEmptyDOMElement();
    facts.access = { isError: false, isPending: false, data: { allowed: true, workspace_eligible: true,
      license_verified: true, license_required: true, course_complete: false, course_required: false,
      course_passed_count: 0, has_recorded_sale: true } };
    facts.plan.isError = true;
    rerender(<MemoryRouter><SalesTrainingGuidance agentId="producer-a" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});
