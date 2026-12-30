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
  modules: ["decisions", "agents", "shipped", "rooms", "media"],
  payload: {
    generated_at: minutesAgo(3),
    counts: { working: 2, waiting_on_you: 1, shipped_today: 2, stuck: 1 },
    cards: [
      {
        id: "sample-open-house",
        title: "Book the room for the spring open house?",
        why: "The invitations wait on this.",
        options: [
          { label: "Yes, book it", cost: "$150" },
          { label: "Not now", cost: null },
        ],
      },
    ],
    agents: [
      { title: "Newsletter: spring issue", state: "working", engine: "Local model", progress: "Second draft written", updated_at: minutesAgo(4) },
      { title: "Recruiting outreach", state: "working", engine: "Claude", progress: "Drafting the third follow-up", updated_at: minutesAgo(11) },
      { title: "Weekly scorecard", state: "waiting", engine: "Claude", progress: "Waiting on the owner decision", updated_at: minutesAgo(26) },
      { title: "Photo library cleanup", state: "stuck", engine: "Local model", progress: "Three runs without a result", updated_at: minutesAgo(47) },
      { title: "Welcome guide", state: "done", engine: "Claude", progress: "Published and checked", updated_at: minutesAgo(70) },
      { title: "Broken link check", state: "done", engine: "Local model", progress: "Every link opens", updated_at: minutesAgo(95) },
    ],
    shipped: [
      { title: "Welcome guide is live", when: daysAgo(0), proof_url: null },
      { title: "New question page", when: daysAgo(1), proof_url: null },
    ],
    // The sample's rooms lead back to the sample, so showing it never opens a real page.
    rooms: [
      { label: "Recruiting", path: "/dashboard/command-center?demo=1" },
      { label: "Training", path: "/dashboard/command-center?demo=1" },
    ],
    media: {
      toolbox: [
        { job: "Find ideas", name: "Question finder", used_for: "Real questions people ask", cost: "Free" },
        { job: "Cut and edit", name: "Clip cutter", used_for: "Cuts long video into shorts", cost: "Free" },
        { job: "Cut and edit", name: "Sound library", used_for: "Music and voice for a cut", cost: "Prepaid credits" },
        { job: "Post and schedule", name: "Post scheduler", used_for: "Queues posts for the week", cost: "Needs your yes" },
      ],
      pieces: [
        { name: "Meet the team", proves: "real people do this work", status: "Ready" },
        { name: "One question, one answer", proves: "hard questions get straight answers", status: "Waiting" },
        { name: "The month in numbers", proves: "the work adds up", status: "Not started" },
      ],
    },
  },
  updated_at: minutesAgo(3),
  can_answer: true,
  answers: {},
};
