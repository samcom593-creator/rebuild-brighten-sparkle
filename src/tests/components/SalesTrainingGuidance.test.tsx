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

  it("uses the established personal production pace to suggest review for an experienced producer", () => {
    Object.assign(facts.access.data!, { allowed: true, has_recorded_sale: true, course_required: false });
    facts.plan.data = { ...producerWorkspaceFixture(), target_source: "assigned_personal_goal" };
    facts.goal.data = 20000;
    open();
    expect(screen.getByRole("heading", { name: "Bring your production back on pace" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Review sales training" })).toBeVisible();
    expect(screen.queryByText(/of 6 sales lessons passed/)).toBeNull();
  });

  it("does not call an on-pace producer behind or require more training", () => {
    Object.assign(facts.access.data!, { allowed: true, has_recorded_sale: true, course_required: false });
    facts.plan.data = { ...producerWorkspaceFixture(), target_source: "assigned_personal_goal", production_ap: 18000 };
    facts.goal.data = 20000;
    const { container } = open();
    expect(container).toBeEmptyDOMElement();
  });

  it("honors a smaller saved goal and never substitutes the agency default", () => {
    Object.assign(facts.access.data!, { has_recorded_sale: true, course_required: false });
    facts.plan.data = { ...producerWorkspaceFixture(), target_source: "assigned_personal_goal", production_ap: 6000 };
    facts.goal.data = 6000;
    const { container, rerender } = open();
    expect(container).toBeEmptyDOMElement();
    facts.plan.data = { ...producerWorkspaceFixture(), target_source: "agency_standard", production_ap: 0 };
    rerender(<MemoryRouter><SalesTrainingGuidance agentId="producer-a" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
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
