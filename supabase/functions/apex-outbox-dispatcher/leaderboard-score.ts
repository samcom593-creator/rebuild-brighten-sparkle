import { formatTeamScore } from "./team-score.ts";

// A display score for channel leaderboards. Callers pass the unadjusted total
// from the dated board every time, including retries.
export function leaderboardAward(totalAP: number, agents: number, period?: "week" | "month") {
  if (!Number.isFinite(totalAP) || !Number.isSafeInteger(agents) || agents < 0) {
    throw new Error("Invalid leaderboard totals");
  }
  const amount = formatTeamScore(totalAP);
  const count = `${agents} ${agents === 1 ? "agent" : "agents"} on the board${period ? ` sold this ${period}` : ""}`;
  return { amount, count, summary: `Team production · ${amount} recognition total · ${count}` };
}
