/** Personal daily milestones derived from the server totals, including later corrections. */
export function dialerPoints(day: { dials: number; convos: number; deals: number }) {
  const activity = Math.min(10, Math.floor(day.dials / 5));
  const conversations = Math.min(60, day.convos * 3);
  const production = day.deals * 50;
  const total = activity + conversations + production;
  const tiers = [
    { name: "Warmup", at: 0 },
    { name: "In rhythm", at: 10 },
    { name: "On a roll", at: 35 },
    { name: "Full stride", at: 70 },
    { name: "Top gear", at: 120 },
  ];
  const index = tiers.filter(tier => total >= tier.at).length - 1;
  return { activity, conversations, production, total, level: tiers[index], next: tiers[index + 1] };
}
