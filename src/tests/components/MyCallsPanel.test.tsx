import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { MyCallsPanel } from "@/components/calltraining/MyCallsPanel";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent" }, isLoading: false }) }));
vi.mock("@/hooks/useAgentMomentum", () => ({
  agentMomentumKey: () => ["momentum"],
  saveCallReview: vi.fn(),
  useAgentMomentum: () => ({ data: { reviewed_call_ids: [] } }),
}));
vi.mock("@/components/calltraining/AgentCoachingCard", () => ({ AgentCoachingCard: () => null }));
vi.mock("@/components/calls/CallAudioPlayer", () => ({ CallAudioPlayer: () => null }));
vi.mock("@/components/calltraining/GradeBreakdown", () => ({ GradeBreakdown: () => null }));

const call = (call_id: string, overall_score: number) => ({
  call_id, call_started_at: "2026-12-17T16:00:00Z", disposition: "Callback", stage_reached: "discovery", overall_score,
  great_call: false, summary: null, coaching_notes: null, improvements: null, scores: null, score_reasons: null,
  script_score: null, script_followed: null, script_steps: null, key_quotes: null, objection_moments: null,
});

vi.mock("@/lib/looseSupabase", () => ({
  looseSupabase: {
    from: (table: string) => {
      const result = table === "v_call_training"
        ? { data: [call("strong", 86), call("middle", 64), call("first", 41)], error: null }
        : { data: [], error: null };
      const chain = { select: () => chain, order: () => chain, limit: () => Promise.resolve(result) };
      return chain;
    },
  },
}));

describe("Your graded calls (agent view)", () => {
  it("shows every score in one neutral tone, primary only at 80+, and no running average", async () => {
    render(<QueryClientProvider client={new QueryClient()}><MyCallsPanel /></QueryClientProvider>);
    expect(await screen.findByText("Your graded calls")).toBeVisible();
    expect(screen.getByText(/3 recent calls\./)).toBeVisible();
    expect(screen.queryByText(/average/i)).not.toBeInTheDocument();
    expect(screen.getByText("86").className).toContain("text-primary");
    for (const score of ["64", "41"]) {
      const cls = screen.getByText(score).className;
      expect(cls).toContain("text-foreground");
      expect(cls).not.toMatch(/rose|red|amber|emerald/);
    }
  });

  it("source carries no red or amber score grading", () => {
    const source = readFileSync("src/components/calltraining/MyCallsPanel.tsx", "utf8");
    const tone = source.slice(source.indexOf("const tone ="), source.indexOf("export function MyCallsPanel"));
    expect(tone).not.toMatch(/rose|red-|amber|emerald/);
    expect(source).not.toMatch(/average \$\{/);
  });
});
