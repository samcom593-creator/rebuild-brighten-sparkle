import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TrainingAssignmentCoverage, TrainingCallSources } from "@/components/calltraining/TrainingCallSources";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc } }));

const sources = {
  calls: 120, native: 100, assigned: 10, inventory: 5, ambiguous: 2, unknown: 3, unresolved_presentations: 1,
  presentation_links: 0, presentation_transcripts: 0, presentation_grades: 0,
  campaigns: [
    { campaign: "Final expense", calls: 80, presentations: 6, sales: 2, presentation_sales: 2 },
    { campaign: "Mortgage", calls: 40, presentations: 0, sales: 0, presentation_sales: 0 },
  ],
  coaching: [{ call_started_at: "2026-12-17T17:00:00Z", score: 72, stage_reached: "discovery", coaching_notes: "Strong opening.", strengths: [], improvements: ["Ask for the next step"] }],
  breakdown: [{ evidence: "readymode", category: "aged", campaign: "Final expense", batch: null, calls: 80, presentations: 6, sales: 2 }],
  identity_review: [],
};
const coverage = {
  categories: [{ category: "aged", eligible: 50, revealed: 20, app_opened: 15, provider_attempt: 12, outcome_logged: 10, ready_without_activity: 8, no_activity_in_period: 30 }],
  agents: [],
};
rpc.mockImplementation((name: string) => Promise.resolve({ data: name === "training_assignment_coverage" ? coverage : sources, error: null }));

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
const NEGATIVE = /\bgaps?\b|no activity|inventory|conflicting|unavailable|Not Available|\b0 (presentations|total|graded)|\b0%|\(0\/0\)/i;

describe("Call sources and coverage on an agent's own audit", () => {
  it("an agent sees their campaigns and reviewed calls with no zeros, data gaps or inventory", async () => {
    const { container } = wrap(<TrainingCallSources days={30} team={false} userId="agent" />);
    expect(await screen.findByText("Final expense")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Your calls by campaign" })).toBeVisible();
    expect(screen.getByText("Strong opening.")).toBeVisible();
    expect(container.textContent).not.toMatch(NEGATIVE);
  });

  it("an agent sees leads worked and ready to call, never unworked counts or 0% bars", async () => {
    const { container } = wrap(<TrainingAssignmentCoverage days={30} team={false} userId="agent" />);
    expect(await screen.findByText("Leads worked this period")).toBeVisible();
    expect(screen.getByText("20")).toBeVisible();
    // ready_without_activity excludes ready leads already worked this period, so the label must say so.
    expect(screen.getByText("Fresh leads ready to call")).toBeVisible();
    expect(screen.getByText("8")).toBeVisible();
    expect(screen.queryByText("Ready to call now")).not.toBeInTheDocument();
    expect(container.textContent).toContain("you have not worked them yet this period");
    expect(screen.getByRole("link", { name: "Work ready leads in My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(container.textContent).not.toMatch(NEGATIVE);
  });

  it("an agent's loading and error copy match the agent title", () => {
    const source = readFileSync("src/components/calltraining/TrainingCallSources.tsx", "utf8");
    expect(source).toContain('positiveOnly ? "Loading your calls…"');
    expect(source).toContain('positiveOnly ? "Your calls by campaign could not be loaded."');
  });

  it("leaders keep the full diagnostics", async () => {
    wrap(<><TrainingCallSources days={30} team={false} userId="lead" leader /><TrainingAssignmentCoverage days={30} team={false} userId="lead" leader /></>);
    expect(await screen.findByRole("heading", { name: "Lead sources and call data gaps" })).toBeVisible();
    expect(await screen.findByText("Ready now with no activity")).toBeVisible();
  });
});
