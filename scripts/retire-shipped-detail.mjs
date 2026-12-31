#!/usr/bin/env node
// PL-WIB-SHIPPED-DATA-BUDGET (2026-10-11) — the remedy check-metric-truth names.
//
// shipped-data.ts and sibling shipped/*.json ship in one lazy chunk.
// Both sources share a single newest-N window. check-metric-truth caps it
// at 1.2 MB and tells you to "drop the `detail` prose from the oldest entries
// (keep `label`)". This is that action as one command, so it is not a hand edit
// across the archive and individual files.
//
//   node scripts/retire-shipped-detail.mjs src/data/shipped-data.ts <keep-newest-N>          # dry run
//   node scripts/retire-shipped-detail.mjs src/data/shipped-data.ts <keep-newest-N> --write
//
// It edits through the TypeScript AST, never a regex: some `detail` values
// start on the line after the key, so a line-based cut would leave a dangling
// string. It refuses to run if a comment sits in front of a detail it would
// drop, unless that comment is a `// forbidden-allow:` line, which exists only
// to excuse that one detail line. Before writing it re-parses the result and
// proves: same entry count; every label, ts and commit byte-identical; the
// newest N details untouched; no detail left at index >= N. Any mismatch
// throws and nothing is written.
import { parseArchive, readShippedFiles } from "./lib/shipped.mjs";
import { insertShippedFiles } from "../shared/shipped-order.mjs";
import { readFileSync, writeFileSync } from "node:fs";

const [file, keepArg, mode] = process.argv.slice(2);
const KEEP = Number(keepArg);
if (!file || !Number.isInteger(KEEP) || KEEP < 0 || (mode && mode !== "--write")) {
  console.error("usage: retire-shipped-detail.mjs <shipped-data.ts> <keep-newest-N> [--write]");
  process.exit(2);
}

const src = readFileSync(file, "utf8");
const before = parseArchive(src);
const files = readShippedFiles(file);
const ordered = before.map(entry => ({ ts: entry.ts.text, entry }));
insertShippedFiles(ordered, files.map(f => f.item));
const kept = new Set(ordered.slice(0, KEEP).map(row => row.entry ?? row));
const cuts = [];
let allowCommentsDropped = 0;
before.forEach((o, i) => {
  if (kept.has(o) || !o.detail) return;
  const p = o.detail.node;
  const start = p.getFullStart(); // includes the leading newline + indentation
  let end = p.getEnd();
  const comments = src
    .slice(start, p.getStart(o.detail.sf))
    .split("\n")
    .map((x) => x.trim())
    .filter((x) => x.startsWith("//") || x.startsWith("/*"));
  if (comments.some((c) => !c.startsWith("// forbidden-allow:")))
    throw new Error(`entry ${i}: a comment sits in front of its detail; edit it by hand`);
  if (comments.length) allowCommentsDropped++;
  if (src[end] === ",") end += 1;
  cuts.push([start, end]);
});

let out = src;
for (const [s, e] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + out.slice(e);

const after = parseArchive(out);
if (after.length !== before.length) throw new Error("entry count changed");
let detailsKept = 0;
let detailsDropped = 0;
before.forEach((b, i) => {
  const a = after[i];
  for (const k of ["label", "ts", "commit"])
    if (b[k]?.text !== a[k]?.text) throw new Error(`entry ${i}: ${k} changed`);
  const unknown = Object.keys(a).filter((k) => !["label", "ts", "commit", "detail"].includes(k));
  if (unknown.length) throw new Error(`entry ${i}: unknown keys ${unknown.join(",")}`);
  if (kept.has(b)) {
    if (b.detail?.text !== a.detail?.text) throw new Error(`entry ${i}: detail changed`);
    if (a.detail) detailsKept++;
  } else {
    if (a.detail) throw new Error(`entry ${i}: detail survived`);
    if (b.detail) detailsDropped++;
  }
});

// Validate every change before writing any file, including JSON details
// that fall outside the same newest-N window as the archive.
const edits = [];
let bytesBefore = Buffer.byteLength(src);
let bytesAfter = Buffer.byteLength(out);
for (const { path, source, item } of files) {
  bytesBefore += Buffer.byteLength(source);
  let next = source;
  if (item.detail !== undefined) {
    if (kept.has(item)) detailsKept++;
    else {
      const { detail, ...rest } = item;
      next = JSON.stringify(rest, null, 2) + "\n";
      const check = JSON.parse(next);
      if ("detail" in check || ["ts", "label", "commit"].some(key => check[key] !== item[key]))
        throw new Error(`${path}: entry changed`);
      edits.push([path, next]);
      detailsDropped++;
    }
  }
  bytesAfter += Buffer.byteLength(next);
}
if (mode === "--write") {
  if (out !== src) writeFileSync(file, out);
  for (const [path, text] of edits) writeFileSync(path, text);
}

console.log(JSON.stringify({
  entries: ordered.length,
  keepNewest: KEEP,
  detailsKept,
  detailsDropped,
  allowCommentsDropped,
  bytesBefore,
  bytesAfter,
  wrote: mode === "--write",
}));
