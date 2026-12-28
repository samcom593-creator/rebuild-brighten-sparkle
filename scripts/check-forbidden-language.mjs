#!/usr/bin/env node
// Fails the build if any forbidden term ever ships to user-facing copy.
// Owned by Website Integrity Bot.
//
// Rules:
//   - High-confidence bans only — false positives kill adoption.
//   - Skips comments (// and /* */), JSX placeholder="..." attrs, and known
//     vendor/build paths. Add patterns to SKIP_LINE_REGEX rather than
//     loosening the term list.
//   - To add a term: append to FORBIDDEN with a one-line reason.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(import.meta.dirname, "..");

export const FORBIDDEN = [
  ["slave account", "racially-charged language; use 'satellite account'"],
  ["slave accounts", "racially-charged language; use 'satellite accounts'"],
  ["army of slave", "racially-charged language"],
  ["lorem ipsum", "placeholder content must never ship"],
  ["delve into", "AI-tell"],
  ["it's important to note", "AI-tell filler"],
  ["seamlessly", "AI-tell — say what actually happens"],
  ["top-tier", "AI-tell vague"],
  ["leverage our", "AI-tell — say 'use'"],
  ["unlock the power", "AI-tell"],
  ["robust solution", "AI-tell"],
  ["cutting-edge", "AI-tell"],
  ["real results from a real", "placeholder testimonial — name the agent + number + timeline"],
  ["real agent who transformed", "placeholder testimonial — name the agent + number + timeline"],
  ["watch how apex changed his life", "placeholder testimonial header — name the agent (this was wired to 'VSL Test' once)"],
  ["seamless integration", "AI-tell — name the integration + what it actually does"],
  ["leading crms", "vague corporate filler — name the CRM"],
  ["built-in solution", "AI-tell corporate larp"],
  ["thousands of agents", "fake-success number — APEX has ~95 agents, not thousands; use landing_live_stats() RPC"],
  ["transform your life", "AI-tell headline — say what changes in concrete terms"],
  ["transform your career", "AI-tell headline — say what changes"],
  ["elevate your", "AI-tell"],
  ["unlock your potential", "AI-tell"],
  ["powerful mobile experience", "AI-tell — show the screen + what it lets the agent do"],
  ["world-class", "AI-tell vague"],
  ["best-in-class", "AI-tell vague"],
  ["game-changer", "AI-tell"],
  ["game changer", "AI-tell"],
  ["95 active agents", "hardcoded fake-success stat — use landing_live_stats() RPC; roster moves daily"],
  ["22 carriers ·", "hardcoded fake-success stat — use landing_live_stats() RPC; carriers_partnered field exists"],
  ["50+ carriers", "marketing inflation — canonical carrier count is landing_live_stats().carriers_partnered (22). Interpolate the variable."],
  ["over 50 carriers", "marketing inflation — canonical carrier count is landing_live_stats().carriers_partnered (22). Interpolate the variable."],
  ["50 carrier partners", "marketing inflation — canonical carrier count is landing_live_stats().carriers_partnered (22). Interpolate the variable."],
  ["unlock personalized", "AI-tell — say what actually shows up on the dashboard, not 'personalized X'"],
  ["accurate projections", "AI-tell — either name the metric that gets projected or drop the promise"],
  ["coaching insights", "AI-tell — say the actual coaching advice, not 'insights'"],
  // wave-ai-tell-copy (2026-11-11, Website Integrity Bot Check #1): the static
  // ban-list never covered these high-confidence AI-tells. Proven-zero in live
  // rendered funnel copy (/, /apply, /vsl) AND in src/ + supabase/functions
  // (only non-copy hit is _shared/humanize.ts, now in SKIP_FILES — it is the
  // de-AI utility that names the tells it strips). Wikipedia "Signs of AI
  // writing" members with no legitimate use in Apex recruiting copy.
  ["supercharge", "AI-tell — say the concrete capability, not 'supercharge your X'"],
  ["a testament to", "AI-tell filler — state the fact, not that it is 'a testament to' something"],
  ["navigate the complex", "AI-tell — name the actual thing the agent does, not 'navigate the complex X'"],
  ["navigate the ever-changing", "AI-tell — name the actual thing, not 'navigate the ever-changing X'"],
  ["in today's fast-paced", "AI-tell opener — 'in today's fast-paced world/market' is filler; cut it"],
  ["in the realm of", "AI-tell — 'in the realm of X' is filler; say 'in X'"],
  ["tapestry", "AI-tell metaphor spam — zero legitimate use in recruiting copy"],
  ["state-of-the-art", "AI-tell vague — name what is actually new or capable about it"],
  ["unparalleled", "AI-tell vague superlative — give the number or comparison instead"],
  ["paradigm shift", "AI-tell corporate larp — say what concretely changed"],
  ["look no further", "AI-tell CTA cliche — say the actual next step"],
  ["a myriad of", "AI-tell — say 'many' or the actual count"],
  ["a plethora of", "AI-tell — say 'a lot of' or the actual count (humanize.ts already strips this at send time)"],
  // wave-placeholder-guard (2026-08-05, Website Integrity Bot Check 5):
  // extra substring markers for placeholder content that must never ship.
  // These 3 are proven-zero false-positive outside SKIP_FILES/SKIP_LINE_REGEX
  // (both John/Jane Doe hits live in JSX placeholder="…" attrs that are
  // already skipped; 'lorem' has zero substring hits in English UI copy).
  ["lorem", "placeholder marker must never ship (partner to 'lorem ipsum'; catches split placeholder text)"],
  ["john doe", "fake-name placeholder must never ship as visible copy (safe as <Input placeholder=> hint — that context is auto-skipped)"],
  // MP-316: no income, commission or lead-cost promise to a hire. Each had zero uses in shipped copy when added.
  ["unlimited income", "income promise"],
  ["unlimited earning", "income promise"],
  ["passive income", "income promise"],
  ["guaranteed commission", "income promise"],
  ["you will earn", "income promise"],
  ["you'll make $", "income promise"],
  ["earn up to", "income promise"],
  ["make up to $", "income promise"],
  ["quit your job", "income promise"],
  ["cheap leads", "lead-cost promise"],
  ["cost per lead", "lead-cost talk: hires never read it"],
  ["jane doe", "fake-name placeholder must never ship as visible copy (safe as <Input placeholder=> hint — that context is auto-skipped)"],
];

// wave-placeholder-guard (2026-08-05): word-boundary / case-sensitive markers
// that would trip on innocent English substrings if added to FORBIDDEN. Each
// entry is [RegExp, reason]. Same SKIP_FILES + SKIP_LINE_REGEX apply.
export const FORBIDDEN_REGEX = [
  [/\bTBD\b/, "TBD placeholder must never ship as visible copy (case-sensitive: covers 'TBD' but not 'outbid' etc)"],
  [/\bREPLACE[_ ]?ME\b/i, "REPLACE_ME / 'replace me' placeholder must never ship (word-bounded: 'replacement' is safe)"],
  [/\[placeholder\]/i, "bracketed [placeholder] annotation must never ship in user-facing copy"],
];

// MP-316 "The Keep": what a new hire reads on the Keep card never mentions pay or what a lead costs. These words are
// fine elsewhere (the deal desk talks commission all day), so they are banned in the Keep files only, SQL included.
const KEEP_FILE = /(^|\/)(Keep[A-Z]\w*\.tsx|useKeep\w*\.ts|keep[A-Z]\w*\.ts|\d+_keep_card\w*\.sql)$/;
export const KEEP_FORBIDDEN_REGEX = [
  [/\b(income|commissions?|earn(s|ed|ings?)?|salary|paychecks?|payouts?|six[- ]figures?)\b/i, "Keep copy makes no income promise"],
  [/\$\d/, "Keep copy carries no dollar amount"],
  [/\b(free|cheap|paid) leads?\b|\bleads? (cost|price)s?\b|\bper lead\b/i, "Keep copy says nothing about what leads cost"],
];

// RENDER-SAFE SUBSET (Website Integrity Bot, MP-WIB-RENDER-AITELL 2026-11-14):
// the terms from FORBIDDEN above that are ALSO safe to scan against LIVE
// RENDERED body text — including DB-driven and user-generated (testimonial)
// copy — with zero risk of flagging a real human's words or a legitimate live
// number. live-render-integrity.mjs imports this and applies ONLY these to the
// rendered DOM of the public funnel; the full list stays SOURCE-only here.
// WHY this is a subset, not the whole list:
//   - Inflation stats ONLY (a number Apex has never had): "thousands of agents",
//     "50+ carriers" etc. "95 active agents" and "22 carriers ·" are
//     DELIBERATELY EXCLUDED — those ARE the real live values rendered from
//     landing_live_stats(), so a render match would be the truth, not a defect.
//   - Pure machine-filler AI-tells no agent would type in a real testimonial.
//   - Marketing superlatives a human might legitimately write (transform your
//     career, world-class, game changer, …) stay OUT — they are caught in
//     source, and crying wolf on a real quote is worse than the miss.
// Every entry MUST be verbatim-present in FORBIDDEN; live-render-integrity.mjs
// asserts that at startup so a future rename here cannot silently stop scanning.
export const RENDER_SAFE_TERMS = new Set([
  "thousands of agents",
  "50+ carriers",
  "over 50 carriers",
  "50 carrier partners",
  "delve into",
  "it's important to note",
  "in today's fast-paced",
  "in the realm of",
  "tapestry",
  "navigate the complex",
  "navigate the ever-changing",
  "a myriad of",
  "a plethora of",
  "paradigm shift",
]);

const TEXT_EXTS = new Set([".tsx", ".ts", ".jsx", ".js", ".md", ".html"]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", ".turbo",
  "scripts", // this file lives here — exempt to avoid self-trigger
]);
// Receipts + banner logs describe the banned terms by name (that's the whole
// point of the fix-record). Same exemption pattern as check-external-link-noopener
// already applies to these files. Add sparingly — the goal is user-facing copy.
const SKIP_FILES = new Set([
  "src/data/shipped-data.ts",
  "src/components/dashboard/WhatShippedTodayBanner.tsx",
  // The outbound de-AI-ify utility: it enumerates the tells it strips, in
  // comments AND in non-comment regex literals (e.g. /\ba plethora of\b/).
  // Exempt for the same reason as the receipt files above — it names the
  // banned terms by design, not as copy that ships to a user.
  "supabase/functions/_shared/humanize.ts",
  // The voice rulebook (1:1 regenerated mirror of master-prompts/125). It
  // LISTS the banned AI-tells as the spec of what not to ship ("BANNED:
  // 'delve' · 'tapestry' · 'in the realm of'"). Internal doc, never rendered
  // to a site visitor. SKIP_FILES (not an inline marker) so the exemption
  // survives the next regen. See memory: prompt_125_regen_ai_tell_pattern.
  "docs/operating-spec.md",
]);

// Lines matching any of these get skipped (legitimate use of a flagged term).
const SKIP_LINE_REGEX = [
  /^\s*\/\//,                          // // comment
  /^\s*\*/,                            // jsdoc / block-comment continuation
  /^\s*\/\*/,                          // /* comment start
  /placeholder\s*=\s*["'][^"']*["']/,  // JSX placeholder attrs (UX, not copy)
  /forbidden-allow/i,                  // explicit opt-in: receipts/docs that name banned terms
];

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".") continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (TEXT_EXTS.has(path.extname(entry.name))) acc.push(full);
  }
  return acc;
}

function runCheck() {
const files = walk(repoRoot);
const migrations = path.join(repoRoot, "supabase/migrations");
for (const name of fs.readdirSync(migrations)) if (KEEP_FILE.test(name)) files.push(path.join(migrations, name));
if (!files.some((f) => /keepCard\.ts$/.test(f))) { console.error("check-forbidden-language: the Keep copy files were not found, so nothing checked them."); process.exit(1); }
const violations = [];

for (const file of files) {
  const rel = path.relative(repoRoot, file);
  if (SKIP_FILES.has(rel)) continue;
  const content = fs.readFileSync(file, "utf8");
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (SKIP_LINE_REGEX.some((rx) => rx.test(line))) continue;
    const lower = line.toLowerCase();
    for (const [term, reason] of FORBIDDEN) {
      if (lower.includes(term.toLowerCase())) {
        violations.push({
          file: path.relative(repoRoot, file),
          line: i + 1,
          term,
          reason,
          snippet: line.trim().slice(0, 140),
        });
      }
    }
    for (const [pattern, reason] of KEEP_FILE.test(rel) && !/^\s*--/.test(line) ? [...FORBIDDEN_REGEX, ...KEEP_FORBIDDEN_REGEX] : FORBIDDEN_REGEX) {
      const m = line.match(pattern);
      if (m) {
        violations.push({
          file: path.relative(repoRoot, file),
          line: i + 1,
          term: m[0],
          reason,
          snippet: line.trim().slice(0, 140),
        });
      }
    }
  }
}

if (violations.length === 0) {
  console.log("✓ check:forbidden-language — no banned terms in user-facing copy");
  process.exit(0);
}

console.error(`\n✗ check:forbidden-language — ${violations.length} violation(s):\n`);
for (const v of violations) {
  console.error(`  ${v.file}:${v.line}`);
  console.error(`    term:   "${v.term}"`);
  console.error(`    reason: ${v.reason}`);
  console.error(`    line:   ${v.snippet}`);
  console.error();
}
console.error("Fix or argue with Website Integrity Bot — do not just remove the check.");
process.exit(1);
}

// Importable without side-effects: the static scan + process.exit run ONLY when
// this file is executed directly (npm run check:forbidden-language). When
// live-render-integrity.mjs imports FORBIDDEN / RENDER_SAFE_TERMS, nothing runs.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runCheck();
