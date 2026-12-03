/** Competition points are computed once from the unadjusted team total for the selected period. */
const scoreFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function teamScore(totalAP: number): number {
  if (!Number.isFinite(totalAP)) throw new Error("Invalid team AP");
  return Math.round(totalAP + 10_000);
}

export const formatPoints = (points: number): string => scoreFormat.format(points);

export function formatTeamScore(totalAP: number | string | null | undefined): string {
  if (totalAP == null || (typeof totalAP === "string" && !totalAP.trim())) return "—";
  const total = Number(totalAP);
  return Number.isFinite(total) ? formatPoints(teamScore(total)) : "—";
}
