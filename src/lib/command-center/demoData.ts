// Sample row for `?demo=1`: the same screen drawn from planted data under a
// made-up brand, with no database read. This is what an owner shows a leader.
import type { CcRow } from "./types";

const daysAgo = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() - days);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
};
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const demoRow: CcRow = {
  slug: "sample",
  brand: {
    shortName: "Summit",
    platformName: "Summit Agency",
    accent: "#4f46e5",
    brandingMode: "white_label",
  },
  modules: ["decisions", "agents", "shipped", "rooms"],
  payload: {
    generated_at: minutesAgo(3),
    counts: { working: 2, waiting_on_you: 1, shipped_today: 2, stuck: 1 },
    cards: [
      {
        id: "sample-income-number",
        title: "Show your income number?",
        why: "The Number piece waits on this.",
        options: [
          { label: "Yes, money received this year", cost: null },
          { label: "Not now", cost: null },
        ],
      },
    ],
    agents: [
      { title: "Media agency: grade version 17", state: "working", engine: "Local model", progress: "Operator seat graded", updated_at: minutesAgo(4) },
      { title: "Recruiting outreach", state: "working", engine: "Claude", progress: "Drafting the third follow-up", updated_at: minutesAgo(11) },
      { title: "Weekly scorecard", state: "waiting", engine: "Claude", progress: "Waiting on the owner decision", updated_at: minutesAgo(26) },
      { title: "Launch board sweep", state: "stuck", engine: "Local model", progress: "Three runs without a result", updated_at: minutesAgo(47) },
      { title: "Retention fixes", state: "done", engine: "Claude", progress: "Shipped and verified", updated_at: minutesAgo(70) },
      { title: "Database links refresh", state: "done", engine: "Local model", progress: "Live links verified", updated_at: minutesAgo(95) },
    ],
    shipped: [
      { title: "Retention fixes live", when: daysAgo(0), proof_url: null },
      { title: "Help desk answers", when: daysAgo(1), proof_url: null },
    ],
    rooms: [{ label: "Recruiting", path: "/dashboard/admin" }],
  },
  updated_at: minutesAgo(3),
  can_answer: true,
  answers: {},
};
