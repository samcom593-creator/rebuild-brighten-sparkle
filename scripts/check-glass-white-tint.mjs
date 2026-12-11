#!/usr/bin/env node
// check:glass-white-tint — ratchet on grey panels in stylesheets.
//
// 2026-12-10, Sam: "remove the ugly gray on the dashboard or any of the other
// screens ... replace it with liquid glass." The grey was not a grey colour
// anyone chose. It was plain white (or the white foreground token) mixed into
// black at 5-30%: hsl(var(--foreground) / .07), hsl(0 0% 100% / .08),
// rgb(255 255 255 / .16). On the black workspace every one of those renders as
// a grey box. PR #394 replaced them with ruby glass (galaxy-money-theme.css,
// --glass-* tokens): a tinted fill with white used only as a highlight on top.
//
// Counted: background / background-color / background-image declarations in
// src/**/*.css whose colours are ALL neutral white or grey, with nothing tinted
// in the same declaration. White on its own makes grey; white as a highlight
// over a red, green or --glass-* fill does not, so those are not counted.
// Black and near-black (lightness under 6%) are fine and not counted.
// A line that must stay neutral can carry the comment `glass-ok` with a reason.
//
// Baseline may fall, never rise. When it falls, lower the number in
// scripts/data/glass-white-tint-baseline.txt.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(process.argv[1], "..", "..");
const BASELINE_FILE = path.join(ROOT, "scripts/data/glass-white-tint-baseline.txt");
const SELFTEST = process.argv.includes("--selftest");

// Neutral colours. A neutral counts as grey when it is a mid grey (6-94% light) or a see-through
// white/grey tint (alpha under .9). Solid white (a switch knob, a white badge) is white, not grey.
const ALPHA = String.raw`(?:\s*[/,]\s*([\d.]+)(%?))?`;
const NEUTRAL_HSL = new RegExp(String.raw`hsla?\(\s*0(?:deg)?[\s,]+0%[\s,]+(\d+(?:\.\d+)?)%` + ALPHA, "g");
const NEUTRAL_TOKEN = new RegExp(String.raw`hsla?\(\s*var\(--(?:foreground|muted-foreground|card-foreground|popover-foreground)\)` + ALPHA, "g");
const RGB = new RegExp(String.raw`rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})` + ALPHA, "g");
const HEX = /#([0-9a-f]{3,8})\b/gi;
// Anything with a hue in the same declaration means the white is a highlight on a colour.
const TINTED = [
  /hsl\(\s*\d+(?:\.\d+)?(?:deg)?\s+(?:[1-9]\d*(?:\.\d+)?|0?\.\d*[1-9])%/, // hsl(H S% ...) with S > 0
  /hsla?\(\s*\d+(?:\.\d+)?\s*,\s*(?:[1-9]\d*(?:\.\d+)?)%/,
  /hsl\(\s*var\(--(?!foreground|muted-foreground|card-foreground|popover-foreground|background|card|popover|border|input|secondary|muted)[a-z0-9-]+\)/,
  /var\(--(?:glass|mb-|gradient|production-art|tone-|medal|ink)/,
  /url\(/,
];

const alphaOf = (num, pct) => (num === undefined ? 1 : pct ? +num / 100 : +num);
const greyish = (lightPct, alpha) => lightPct >= 6 && (lightPct <= 94 || alpha < 0.9);

function isGreyDecl(value) {
  if (/glass-ok/.test(value)) return false;
  if (TINTED.some((re) => re.test(value))) return false;
  let grey = false;
  for (const m of value.matchAll(NEUTRAL_HSL)) if (greyish(+m[1], alphaOf(m[2], m[3]))) grey = true;
  for (const m of value.matchAll(NEUTRAL_TOKEN)) if (alphaOf(m[1], m[2]) < 0.9) grey = true; // white text colour used as a tint
  for (const m of value.matchAll(HEX)) {
    let h = m[1]; if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (Math.max(r, g, b) - Math.min(r, g, b) > 10) return false; // a real colour
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    if (greyish((r / 255) * 100, a)) grey = true;
  }
  for (const m of value.matchAll(RGB)) {
    const [r, g, b] = [+m[1], +m[2], +m[3]];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 10) return false; // a real colour
    if (greyish((r / 255) * 100, alphaOf(m[4], m[5]))) grey = true;
  }
  return grey;
}

function declarations(css) {
  // keep `glass-ok` comments attached to their declaration, drop every other comment
  // (newlines inside a comment are kept so line numbers still match the file)
  const src = css.replace(/\/\*([\s\S]*?)\*\//g, (_, body) => (/glass-ok/.test(body) ? " glass-ok " : " ") + body.replace(/[^\n]/g, ""));
  const out = [];
  const re = /(?:^|[;{\s])(background(?:-color|-image)?)\s*:\s*([^;{}]*)/g;
  let m;
  const lines = css.split("\n");
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index + m[0].length - m[2].length).split("\n").length;
    // a `glass-ok` note on the declaration's own line (before or after the semicolon) exempts it
    const value = /glass-ok/.test(lines[line - 1] ?? "") ? `${m[2]} glass-ok` : m[2];
    out.push({ prop: m[1], value, line });
  }
  return out;
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".css")) out.push(p);
  }
}

if (SELFTEST) {
  const cases = [
    ["background: hsl(var(--foreground) / .07);", true],
    ["background-color: hsl(0 0% 100% / .08);", true],
    ["background: rgb(255 255 255 / .16);", true],
    ["background: linear-gradient(150deg, hsl(var(--foreground) / .07), transparent 65%);", true],
    ["background-color: hsl(0 0% 12%);", true],
    ["background: hsl(0 0% 3.5%);", false],
    ["background: radial-gradient(hsl(0 0% 100% / .3), transparent), hsl(356 88% 56% / .1);", false],
    ["background: var(--glass-sheen), var(--glass-tint), hsl(var(--glass-base) / .62);", false],
    ["background: hsl(var(--primary) / .13);", false],
    ["background: rgb(0 0 0 / .35);", false],
    ["background: hsl(0 0% 100% / .1); /* glass-ok: white medal */", false],
    ["background: transparent;", false],
    ["background: linear-gradient(90deg, transparent, #ff1f45 30%, #fff 50%, transparent);", false],
    ["background: #fff;", false],
    ["background: white;", false],
    ["background: hsl(0 0% 100%);", false],
    ["background: hsl(var(--foreground));", false],
    ["background: #ffffff1a;", true],
    ["background: #333;", true],
    ["background: rgba(255, 255, 255, 0.12);", true],
    ["background: #0a0a0a;", false],
  ];
  let bad = 0;
  for (const [css, want] of cases) {
    const got = declarations(`.x { ${css} }`).some((d) => isGreyDecl(d.value));
    if (got !== want) { bad++; console.error(`selftest: ${css} -> ${got}, want ${want}`); }
  }
  if (bad) process.exit(1);
  console.log(`[check-glass-white-tint] selftest OK — ${cases.length} cases`);
  process.exit(0);
}

const files = []; walk(path.join(ROOT, "src"), files);
let count = 0; const perFile = new Map(); const samples = [];
for (const f of files) {
  for (const d of declarations(fs.readFileSync(f, "utf8"))) {
    if (!isGreyDecl(d.value)) continue;
    count++; perFile.set(f, (perFile.get(f) ?? 0) + 1);
    if (samples.length < (process.env.ALL ? 999 : 12)) samples.push(`${path.relative(ROOT, f)}:${d.line}  ${d.prop}: ${d.value.trim().slice(0, 90)}`);
  }
}
const BASELINE = Number(fs.readFileSync(BASELINE_FILE, "utf8").trim());
if (count > BASELINE) {
  console.error(`[check-glass-white-tint] FAIL — ${count} white/grey-only backgrounds in src CSS, baseline ${BASELINE} (+${count - BASELINE}).`);
  console.error("[check-glass-white-tint] White mixed into black is grey. Use the ruby glass tokens (var(--glass-sheen), var(--glass-tint), hsl(var(--glass-base) / a)) or a brand colour; white only as a highlight over a tint.");
  for (const [f, c] of [...perFile].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.error(`  ${String(c).padStart(4)}  ${path.relative(ROOT, f)}`);
  for (const s of samples) console.error(`    ${s}`);
  process.exit(1);
}
console.log(`[check-glass-white-tint] OK — ${count} white/grey-only backgrounds in ${perFile.size} of ${files.length} CSS files scanned (baseline ${BASELINE}).`);
if (count < BASELINE) console.log(`  Ratchet drop available: lower scripts/data/glass-white-tint-baseline.txt from ${BASELINE} to ${count}`);
