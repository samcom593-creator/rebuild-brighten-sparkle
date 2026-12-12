/** The dollar award includes the team bonus once on the unadjusted total for the selected period. */
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function teamScore(totalAP: number): number {
  if (!Number.isFinite(totalAP)) throw new Error("Invalid team AP");
  return (Math.round(totalAP * 100) + 1_000_000) / 100;
}

export function formatTeamScore(totalAP: number | string | null | undefined): string {
  if (totalAP == null || (typeof totalAP === "string" && !totalAP.trim())) return "—";
  const total = Number(totalAP);
  return Number.isFinite(total) ? dollars.format(teamScore(total)) : "—";
}
