#!/usr/bin/env node
// check:retired-gold-literals — absolute ban on the retired Apex brand gold.
// Owned by Website Integrity Bot.
//
// WHY THIS EXISTS (the blind spot the two hex guards leave open):
//   check-hex-color-areas.mjs catches the Tailwind bracket form `[#XXXXXX]`.
//   check-hex-in-jsx-style.mjs catches hex literals that sit *directly* inside
//   a JSX inline `style={{ ... }}` object or a color string-attribute
//   (`fill="#..."`, `stroke="#..."`, `color="#..."`, ...).
//   NEITHER sees a hex assigned to a `const` and then consumed through a
//   variable — the exact shape that silently re-shipped retired gold after the
//   Apex->Galaxy rebrand:
//     const colorHex = "#C9A961";                       // NextStepFunnelStrip
//     style={{ background: `...${colorHex}cc...` }}       // guard sees no hex
//     const palette = ["#c9a961", "#8a7340", ...];       // DealsTicker (public)
//     <span style={{ color: palette[i] }} />             // guard sees no hex
//   Both drove live color on shipped surfaces (one admin funnel, one PUBLIC
//   landing ticker) while passing every existing hex gate.
//
// WHAT IT BANS:
//   The two de-blessed retired-brand literals ONLY — #c9a961 (accent gold) and
//   #8a7340 (deep gold). The Galaxy brand accent is the HSL token --primary
//   (red), consumed via hsl(var(--primary) / <alpha>) or Tailwind `primary`,
//   never a raw gold hex. These two literals have no legitimate live use; this
//   is a hard zero, not a ratchet. Other decorative gold-family hexes
//   (#e8bb2b, #d9a41a, bronze, champagne, ...) are out of scope here — they are
//   governed by the palette-area guards, not by this brand-literal ban.
//
// SCANS: every src/**/*.{ts,tsx,js,jsx}, comments stripped first so a historical
//   mention in a code comment (e.g. section-heading.tsx documenting the old
//   badge color) does not trip the gate.
//
// EXCLUDED: narrative files that quote historical hex as immutable prose, same
//   spirit as check-hex-in-jsx-style's EXCLUDED_FILES:
//     src/data/shipped-data.ts            (the WIB shipped ledger)
//     src/components/dashboard/WhatShippedTodayBanner.tsx
//
// OPT-OUT: `retired-gold-allow:<short-kebab-reason>` on the same line or any of
//   the 5 lines directly above (mirrors the sibling guards' palette-allow
//   lookback). Default posture is banned; a marker is a deliberate, reviewed
//   exception, not a silent pass.

import fs from "node:fs";
import path from "node:path";
import { stripComments } from "./lib/strip-comments.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const SCAN_DIRS = ["src"];
const EXCLUDED_FILES = new Set([
  "src/data/shipped-data.ts",
  "src/components/dashboard/WhatShippedTodayBanner.tsx",
]);

// Retired Apex brand gold. Case-insensitive. Deep gold + accent gold.
const BANNED_RX = /#(?:c9a961|8a7340)\b/i;
const ALLOW_RX = /retired-gold-allow/;
const ALLOW_LOOKBACK = 5;

function walk(dir, acc = []) {
  const abs = path.join(repoRoot, dir);
  if (!fs.existsSync(abs)) return acc;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, acc);
    else if (/\.(tsx?|jsx?)$/.test(entry.name)) acc.push(rel);
  }
  return acc;
}

// Comment removal uses the shared lexer (scripts/lib/strip-comments.mjs): it
// blanks comment bytes to spaces WITHOUT touching string bodies — string
// contents are exactly where live-code hex literals live — and preserves
// newlines, so the line-by-line scan below reports accurate line numbers even
// after a multi-line block comment. Held to ground truth by
// scripts/tests/strip-comments.test.mjs; check:strip-comments-copies bans a
// hand-rolled copy.
const hits = [];
for (const rel of walk(SCAN_DIRS[0])) {
  if (EXCLUDED_FILES.has(rel)) continue;
  const raw = fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const stripped = stripComments(raw);
  const strippedLines = stripped.split("\n");
  const rawLines = raw.split("\n");
  for (let i = 0; i < strippedLines.length; i++) {
    if (!BANNED_RX.test(strippedLines[i])) continue;
    // allow-marker on this line or up to ALLOW_LOOKBACK lines above (raw src,
    // so the marker can live in a comment)
    let allowed = false;
    for (let j = Math.max(0, i - ALLOW_LOOKBACK); j <= i; j++) {
      if (ALLOW_RX.test(rawLines[j] ?? "")) { allowed = true; break; }
    }
    if (!allowed) {
      const m = strippedLines[i].match(BANNED_RX);
      hits.push(`${rel}:${i + 1} ${m[0]}`);
    }
  }
}

if (hits.length) {
  console.error(
    `check:retired-gold-literals FAILED — ${hits.length} retired Apex gold literal(s) found.\n` +
    `The Galaxy accent is hsl(var(--primary)) (red), never raw gold. Replace with the\n` +
    `--primary token, or add a reviewed \`retired-gold-allow:<reason>\` marker if truly needed.\n`
  );
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}

console.log("check:retired-gold-literals OK — 0 retired Apex gold literals in src (#c9a961 / #8a7340 banned tree-wide).");
