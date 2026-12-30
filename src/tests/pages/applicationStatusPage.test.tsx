import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { status, step } = vi.hoisted(() => ({ status: vi.fn(), step: vi.fn() }));
vi.mock("@/hooks/useApplicationStatus", () => ({ useApplicationStatus: status }));
vi.mock("@/components/next-step/useNextStepData", () => ({ useMyNextStep: step }));
vi.mock("@/components/landing/ApplicationConfirmationV2", () => ({ ApplicationConfirmationV2: () => <div>confirmation</div> }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: vi.fn() } } }));
import ApplicationStatus from "@/pages/ApplicationStatus";

const show = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={["/status/a1"]}>
      <Routes><Route path="/status/:applicationId" element={<ApplicationStatus />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const snap = { data: { license_status: "unlicensed" }, isLoading: false };
const examBooked = { isLoading: false, data: {
  stage_key: "exam_scheduled", stage_display_name: "Exam Scheduled", first_name: "Dana", next_action_label: "Take your state exam",
  next_action_url: null, days_in_stage: 20, candidate_message_template: "{{first_name}}, your state exam is on the calendar.",
} };

describe("applicant status page", () => {
  beforeEach(() => { status.mockReturnValue(snap); step.mockReturnValue(examBooked); });

  it.each([["status", () => status.mockReturnValue({ data: undefined, isLoading: true })],
           ["next step", () => step.mockReturnValue({ data: undefined, isLoading: true })]])(
    "holds the whole page while the %s loads, so nothing gets pushed down", (_, arrange) => {
      arrange(); show();
      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.queryByText("confirmation")).toBeNull();
      expect(screen.queryByPlaceholderText("Type your question")).toBeNull();
    });

  it("shows the filled message, no staff timing, and ticks finished milestones", () => {
    const { container } = show();
    expect(screen.getByText("Dana, your state exam is on the calendar.")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\{\{|SLA|in stage|Stall/);
    expect(screen.getByRole("button", { name: /I scheduled my exam/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /I passed my exam/ })).toBeEnabled();
  });

  it("still opens when the application has no next step", () => {
    step.mockReturnValue({ data: null, isLoading: false }); show();
    expect(screen.getByText("confirmation")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Type your question")).toBeInTheDocument();
  });
});
