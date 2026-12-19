import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { MyCallsPanel } from "@/components/calltraining/MyCallsPanel";
import { GradeBreakdown } from "@/components/calltraining/GradeBreakdown";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent" }, isLoading: false }) }));
vi.mock("@/hooks/useAgentMomentum", () => ({
  agentMomentumKey: () => ["momentum"],
  saveCallReview: vi.fn(),
  useAgentMomentum: () => ({ data: { reviewed_call_ids: [] } }),
}));
vi.mock("@/components/calltraining/AgentCoachingCard", () => ({ AgentCoachingCard: () => null }));
vi.mock("@/components/calls/CallAudioPlayer", () => ({ CallAudioPlayer: () => null }));
// GradeBreakdown renders for real: it is what the agent sees one tap into a graded call.
vi.mock("@/hooks/useCallAudioAvailability", () => ({ useCallAudioAvailability: () => ({ data: false }) }));

const call = (call_id: string, overall_score: number) => ({
  call_id, call_started_at: "2026-12-17T16:00:00Z", disposition: "Callback", stage_reached: "discovery", overall_score,
  great_call: false, summary: null, coaching_notes: null, improvements: null, scores: null, score_reasons: null,
  script_score: null, script_followed: null, script_steps: null, key_quotes: null, objection_moments: null,
});
const lowParts = {
  scores: { opening: 3, discovery: 9, presentation: 6 },
  score_reasons: { opening: { reason: "Opened before confirming the name." } },
  script_score: 4, script_followed: "final expense",
  script_steps: [{ step: "Confirm the name", status: "skipped" }, { step: "Ask about coverage", status: "partly" }, { step: "Book the next step", status: "done" }],
};

vi.mock("@/lib/looseSupabase", () => ({
  looseSupabase: {
    from: (table: string) => {
      const result = table === "v_call_training"
        ? { data: [call("strong", 86), call("middle", 64), { ...call("first", 41), ...lowParts }], error: null }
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

  it("opening a call with a low part score shows no red or amber grading", async () => {
    render(<QueryClientProvider client={new QueryClient()}><MyCallsPanel /></QueryClientProvider>);
    const toggle = (await screen.findByText("41")).closest("button");
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle as HTMLButtonElement);
    const item = toggle?.closest("li") as HTMLElement;
    const opening = within(item).getByText("Opening").closest("tr") as HTMLElement;
    expect(within(opening).getByText("3/10").className).toContain("text-foreground");
    expect(within(item).getByText("9/10").className).toContain("text-primary");
    expect(within(item).queryByLabelText("skipped")).not.toBeInTheDocument();
    expect(within(item).getByLabelText("not done on this call")).toBeInTheDocument();
    expect(item.innerHTML).not.toMatch(/text-(rose|amber|red)-/);
  });

  it("leader views keep the coloured grading", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <GradeBreakdown scores={lowParts.scores} reasons={lowParts.score_reasons} scriptScore={4} scriptFollowed="final expense" steps={lowParts.script_steps} />
      </QueryClientProvider>,
    );
    expect(container.innerHTML).toMatch(/text-rose-700/);
    expect(screen.getByLabelText("skipped")).toBeInTheDocument();
  });

  it("source carries no red or amber score grading", () => {
    const source = readFileSync("src/components/calltraining/MyCallsPanel.tsx", "utf8");
    const tone = source.slice(source.indexOf("const tone ="), source.indexOf("export function MyCallsPanel"));
    expect(tone).not.toMatch(/rose|red-|amber|emerald/);
    expect(source).not.toMatch(/average \$\{/);
    expect(source).toMatch(/<GradeBreakdown [^>]*\bneutral\b/);
  });
});
