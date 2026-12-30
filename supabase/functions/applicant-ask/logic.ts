import { SCHEDULING_LINKS } from "../_shared/scheduling-links.ts";
// Pure pieces of applicant-ask, kept here so they are unit-tested without the network.

export type Win = { first_name: string; days: number; alp: number };
export type Faq = { q: string; a: string };

export function validQuestion(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const q = v.replace(/\s+/g, " ").trim();
  return q.length >= 3 && q.length <= 500 ? q : null;
}

const STAGE_HELP: Record<string, string> = {
  unlicensed: "has applied and has not bought the pre-licensing course yet. Next step: buy the course and start it.",
  course_purchased: "bought the pre-licensing course. Next step: work through it daily and finish it.",
  finished_course: "finished the course. Next step: book the state exam.",
  test_scheduled: "has the state exam booked. Next step: practice tests until scoring 80%+, then pass the exam.",
  passed_test: "passed the state exam. Next step: fingerprints/background check and apply for the license.",
  fingerprints_done: "finished fingerprints. Next step: wait for the state to issue the license, then tell us the license number.",
  waiting_on_license: "is waiting on the state to issue the license.",
  licensed: "is licensed. Next step: book the licensed onboarding call and get contracted.",
};

export function buildSystemPrompt(ctx: {
  firstName: string;
  state: string;
  licenseStatus: string;
  licenseProgress: string;
  stageKey: string | null;
  faq: Faq[];
  wins: Win[];
}): string {
  const where = STAGE_HELP[ctx.licenseProgress] ?? STAGE_HELP.unlicensed;
  const faq = ctx.faq.filter((f) => f.q && f.a).map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n\n");
  const wins = ctx.wins
    .map((w) => `- ${w.first_name} joined ${w.days} days ago and has $${Math.round(w.alp).toLocaleString("en-US")} a year of premium in active client policies (premium, not pay)`)
    .join("\n");
  return `You are the Galaxy Financial licensing assistant on an applicant's status page. Galaxy Financial is a life insurance agency; applicants get their state life insurance license, then get contracted and start writing policies.

The applicant: ${ctx.firstName || "the applicant"}, state ${ctx.state || "unknown"}. Right now they ${where}${ctx.stageKey ? ` (pipeline stage: ${ctx.stageKey})` : ""}.

Answer ONLY from the FACTS below and the stage above. Rules:
- Reply in under 90 words, plain text, direct and encouraging. Talk to them like a teammate. Point them to their next step.
- Never promise or estimate income, commission rates, or how fast they will earn. You may mention the verified results below as what other new agents have done.
- Never give legal or tax advice, and never ask for passwords, SSNs or payment details.
- State-specific rules (exam vendor, fees, fingerprint process) differ by state: if the FACTS do not cover their state, say so.
- If the FACTS do not answer the question, or they ask for a person, set needs_human to true and tell them a recruiter will reach out.

FACTS:
${faq || "(none)"}

Verified results from new Galaxy agents:
${wins || "(none listed today)"}

You can always suggest booking a licensing call: ${SCHEDULING_LINKS.licensing}

Respond with ONLY a JSON object: {"answer": "...", "needs_human": true|false}`;
}

export function parseModelReply(text: string): { answer: string; needs_human: boolean } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    const answer = typeof o.answer === "string" ? o.answer.trim() : "";
    if (!answer) return null;
    return { answer: answer.slice(0, 1200), needs_human: o.needs_human === true };
  } catch (e) {
    console.error("applicant-ask: unparseable model reply", String(e));
    return null;
  }
}

// ── No-LLM mode ─────────────────────────────────────────────────────────────
// Used whenever the model is unavailable: answer from one FAQ row picked by keyword, or from
// the applicant's own stage for "what's my next step", else hand the question to a human.
// Rows that may be stale for applicants (Telegram, seminars, the ICA deposit, dollar figures,
// pay talk) are never quoted automatically; those questions go to a recruiter.
export type KwFaq = { q: string; a: string; keywords: string[]; category?: string; escalate?: boolean };

const GENERIC = new Set([
  "how", "long", "what", "when", "where", "who", "why", "my", "do", "i", "need", "next", "can", "get",
  "take", "before", "after", "then", "time", "state", "step", "happens", "start", "first", "find",
  "help", "much", "make", "ready", "change", "number", "phone", "access", "join", "day", "one",
]);
const UNSAFE = /telegram|seminar|\bICA\b|\$\s?\d|commission|salary|income/i;
const NEXT_STEP = /\b(next step|what('?s| is) next|what do i do( now)?|where am i|my status|what now)\b/i;

export function keywordAnswer(question: string, faqs: KwFaq[], licenseProgress: string): { answer: string; needs_human: boolean } | null {
  const q = question.toLowerCase();
  if (NEXT_STEP.test(q)) {
    const where = STAGE_HELP[licenseProgress] ?? STAGE_HELP.unlicensed;
    return { answer: `Right now you ${where.replace(/^has |^is /, (m) => (m === "has " ? "have " : "are "))} Mark each step on this page as you finish it so your recruiter sees you move.`, needs_human: false };
  }
  const tokens = [...new Set(q.match(/[a-z][a-z-]+/g) ?? [])];
  const hit = (t: string, k: string) => t === k || (k.length >= 5 && t.startsWith(k)) || (t.length >= 5 && k.startsWith(t));
  const usable = faqs.filter((f) => f.a && f.category !== "money" && f.category !== "seminar" && !UNSAFE.test(f.a) && !UNSAFE.test(f.q))
    .map((f) => ({ f, strong: f.keywords.map((k) => k.toLowerCase()).filter((k) => k.length >= 3 && !GENERIC.has(k)) }));
  // Each question word is worth 1 / (number of answers it matches): a rare word ("passed",
  // "cost") outweighs one many answers share ("license"). Ties go to the earlier row.
  const weight = new Map(tokens.map((t) => [t, usable.filter((u) => u.strong.some((k) => hit(t, k))).length]));
  let best: { faq: KwFaq; score: number } | null = null;
  for (const u of usable) {
    const score = tokens.reduce((sum, t) => (u.strong.some((k) => hit(t, k)) ? sum + 1 / (weight.get(t) || 1) : sum), 0);
    if (score > 0 && (!best || score > best.score + 1e-9)) best = { faq: u.f, score };
  }
  return best ? { answer: best.faq.a.trim().slice(0, 1200), needs_human: best.faq.escalate === true } : null;
}
