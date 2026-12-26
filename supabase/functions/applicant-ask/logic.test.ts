import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildSystemPrompt, parseModelReply, validQuestion } from "./logic.ts";

Deno.test("validQuestion trims, collapses and bounds", () => {
  assertEquals(validQuestion("  how   long?  "), "how long?");
  assertEquals(validQuestion("hi"), null);
  assertEquals(validQuestion("x".repeat(501)), null);
  assertEquals(validQuestion(42), null);
});

Deno.test("parseModelReply reads fenced JSON and defaults needs_human to false", () => {
  assertEquals(parseModelReply('```json\n{"answer":"Book the exam."}\n```'), { answer: "Book the exam.", needs_human: false });
  assertEquals(parseModelReply('{"answer":"A recruiter will call.","needs_human":true}')?.needs_human, true);
  assertEquals(parseModelReply("no json here"), null);
  assertEquals(parseModelReply('{"answer":""}'), null);
});

Deno.test("system prompt carries stage, facts and wins, and forbids income promises", () => {
  const p = buildSystemPrompt({
    firstName: "Dee", state: "TX", licenseStatus: "unlicensed", licenseProgress: "finished_course", stageKey: "course_completed",
    faq: [{ q: "How long does licensing take?", a: "3 to 6 weeks." }],
    wins: [{ first_name: "Cari", days: 84, alp: 21484 }],
  });
  assert(p.includes("book the state exam"));
  assert(p.includes("3 to 6 weeks."));
  assert(p.includes("Cari joined 84 days ago and has $21,484 a year of premium in active client policies"));
  assert(p.includes("Never promise or estimate income"));
});

import { keywordAnswer } from "./logic.ts";
const FAQS = [
  { q: "What's the fingerprinting process?", a: "Book IdentoGO, bring ID.", keywords: ["fingerprint", "fingerprints", "identogo", "background"], category: "licensing" },
  { q: "How do I schedule my exam?", a: "Book with Pearson VUE or PSI for your state.", keywords: ["schedule", "exam", "book", "pearson", "psi", "test", "state"], category: "licensing" },
  { q: "Where is the seminar link?", a: "In Telegram.", keywords: ["seminar", "link"], category: "seminar" },
  { q: "What does Galaxy pay?", a: "Up to 100% comp.", keywords: ["pay", "earn"], category: "money" },
];

Deno.test("keyword mode picks the matching FAQ, prefix-matching plurals", () => {
  assertEquals(keywordAnswer("how do fingerprints work?", FAQS, "passed_test")?.answer, "Book IdentoGO, bring ID.");
  assertEquals(keywordAnswer("Where do I book the exam?", FAQS, "finished_course")?.answer, "Book with Pearson VUE or PSI for your state.");
});

Deno.test("keyword mode never quotes stale or pay rows, and generic words alone do not match", () => {
  assertEquals(keywordAnswer("where's the seminar link", FAQS, "unlicensed"), null);
  assertEquals(keywordAnswer("how much will I earn and pay", FAQS, "unlicensed"), null);
  assertEquals(keywordAnswer("how long will it take", FAQS, "unlicensed"), null);
});

Deno.test("what's next answers from the applicant's own stage", () => {
  const r = keywordAnswer("What's next for me?", FAQS, "finished_course");
  assert(r?.answer.startsWith("Right now you finished the course. Next step: book the state exam."));
});

Deno.test("an escalate row answers and still hands the question to a person", () => {
  const r = keywordAnswer("how much do the fees cost?", [{ q: "Cost", a: "Depends on your state.", keywords: ["cost", "fees"], escalate: true }], "unlicensed");
  assertEquals(r, { answer: "Depends on your state.", needs_human: true });
});

Deno.test("keyword variants of one word count once; earlier row wins a tie", () => {
  const faqs = [
    { q: "After passing", a: "Apply through NIPR.", keywords: ["nipr", "pass", "passed"] },
    { q: "Before applying", a: "No license needed to apply.", keywords: ["apply", "applying", "unlicensed"] },
  ];
  assertEquals(keywordAnswer("I passed, how do I apply for the license", faqs, "passed_test")?.answer, "Apply through NIPR.");
  assertEquals(keywordAnswer("Do I need a license before I apply?", faqs, "unlicensed")?.answer, "No license needed to apply.");
});

Deno.test("rare words outweigh shared ones", () => {
  const faqs = [
    { q: "Timeline", a: "3 to 6 weeks.", keywords: ["licensing", "licensed"] },
    { q: "Course", a: "Use XCEL.", keywords: ["course", "xcel"] },
    { q: "Cost", a: "Depends on state.", keywords: ["cost", "fees", "course"] },
    { q: "After passing", a: "Apply through NIPR.", keywords: ["nipr", "passed"] },
    { q: "Licensed", a: "Book the call.", keywords: ["licensed", "contracting"] },
  ];
  assertEquals(keywordAnswer("I passed, how do I apply for the license", faqs, "x")?.answer, "Apply through NIPR.");
  assertEquals(keywordAnswer("how much does the course cost", faqs, "x")?.answer, "Depends on state.");
  assertEquals(keywordAnswer("which course should I buy", faqs, "x")?.answer, "Use XCEL.");
  assertEquals(keywordAnswer("how long to get licensed", faqs, "x")?.answer, "3 to 6 weeks.");
});
