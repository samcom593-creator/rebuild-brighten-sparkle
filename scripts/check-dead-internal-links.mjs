#!/usr/bin/env node
import { stripComments } from "./lib/strip-comments.mjs";
/**
 * check-dead-internal-links.mjs — every in-app link must point at a declared route.
 *
 * WHY: react-router renders path="*" for anything it does not recognise, and
 * vercel.json 200s every URL (MP-295), so a link to a route that does not exist
 * is invisible to HTTP monitoring, invisible to the post-deploy route smoke
 * (fixed list), and invisible to tsc (`to` is just a string). The only symptom
 * is a user clicking a button and landing on "That path doesn't exist."
 *
 * Found by MP-433: three such links shipped — a per-agent row pointing at
 * /admin/agents (no such route; /dashboard/agents is the real one) and two
 * CTAs on /dashboard/client-marketing pointing at /dashboard/recruiting/pipeline
 * (siblings /dashboard/recruiting/{follow-ups,hires,interviews} exist, that one
 * never did).
 *
 * NO BASELINE COUNT, deliberately. A count-only floor is fungible — a real
 * regression can be laundered by an unrelated pay-down and still read green
 * (MP-356/357). The contract here is zero, which cannot be traded against.
 *
 * Could-not-look is never a pass: if the router cannot be read or parses to
 * zero routes, this exits 1 rather than reporting a clean tree (MP-399).
 *
 * MP-501 widened the scan to supabase/functions. MP-433 fixed
 * /dashboard/recruiting/pipeline at two src/ call sites and the identical string
 * survived one directory over, in the Slack template an applicant's submission
 * fires — the sweep stopped at the instance, not the class (MP-345). Edge
 * functions address the app by ABSOLUTE URL because their output lands in an
 * inbox or a Slack channel, where a relative path has no base to resolve
 * against, so the four link-attribute patterns above (all anchored on a leading
 * "/") matched zero of them. ORIGIN_PATTERN grades that form, in both roots.
 *
 * The loose ||/?? fallback pattern is src-only, deliberately. In an edge
 * function a bare "/..." string is usually a filesystem or API path, not a
 * destination: applied to supabase/functions it produced exactly one hit,
 * apex-mcp's `args.cwd ?? "/Users/samjames/projects/..."`, which is not a link.
 * Narrowing where a pattern is TRUSTED beats allowlisting what it gets wrong.
 */
import fs from "node:fs";
import path from "node:path";

const ROUTER = "src/App.tsx";

/** Roots, and which pattern set each one earns. `loose` enables the ||/?? 
 *  fallback pattern, which is only trustworthy where paths mean routes. */
const SCAN_ROOTS = [
  { dir: "src", loose: true },
  { dir: "supabase/functions", loose: false },
];

/** The app's own origin. An edge function writes these into email and Slack,
 *  so a dead one is a dead link in someone's inbox — invisible to the crawler
 *  (it never authenticates as that recipient) and to HTTP monitoring, which
 *  gets vercel.json's 200 for every URL (MP-295). */
// `|` and `>` terminate the path: Slack renders links as <url|label>, and a
// bare origin in prose is often followed by punctuation, so trailing .,;: are
// trimmed too. Without this a test fixture's "<...follow-ups|Open ...>" parsed
// as a route named "follow-ups|Open" and the guard reported a bug that was a
// mis-parse of its own making.
const ORIGIN_PATTERN = /https:\/\/(?:www\.)?(?:apex-financial|galaxyfinancial)\.org(\/[^"'`\s\\)|>]*)?/g;

/** A last segment with a file extension is a file in public/, not a route.
 *  Resolved against the filesystem rather than skipped: MP-501 found
 *  index.html's Organization JSON-LD pointing at /apex-logo.png and
 *  StateCareerLanding's JobPosting at /og-image.jpg, NEITHER of which exists.
 *  vercel.json 200s every URL (MP-295), so both returned the SPA shell —
 *  byte-identical to a path that certainly does not exist — and every crawler
 *  fetching Apex's logo got an HTML document with a 200 and no way to tell. */
const PUBLIC_DIR = "public";
function assetVerdict(target) {
  const last = target.split("/").pop() ?? "";
  if (!/\.[a-z0-9]{2,12}$/i.test(last)) return null; // not an asset reference
  return fs.existsSync(path.join(PUBLIC_DIR, target.replace(/^\//, ""))) ? "ok" : "missing";
}

/** Strip // and /* *\/ comments, PRESERVING line count — a link inside a
 *  comment must not count (MP-277's footnote bug), but a collapsed block
 *  comment shifts every line number after it and makes the report lie. */
export function parseRoutes(routerSrc) {
  return [...stripComments(routerSrc).matchAll(/path="([^"]+)"/g)].map((m) => m[1]);
}

/** A concrete target is declared if some route matches segment-for-segment,
 *  with :param as a wildcard. path="*" is the 404 itself and never matches. */
export function isDeclared(target, routes) {
  const t = target.split("/").filter(Boolean);
  for (const r of routes) {
    if (r === "*") continue;
    const rs = r.split("/").filter(Boolean);
    if (rs.length !== t.length) continue;
    let ok = true;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i] === "*") { ok = true; break; }
      if (rs[i].startsWith(":")) continue;
      if (rs[i] !== t[i]) { ok = false; break; }
    }
    if (ok) return r;
  }
  return null;
}

/** Declared, but built for signed-out prospects and keyed by auth user id. Staff
 *  code has an agents.id or an applications.id, so an in-app link here resolves
 *  to a real route and still renders "not available" every time. Found
 *  2026-12-17: the XCEL card on /dashboard passed an application id and
 *  /dashboard/builders an agent id. Sharing the page goes through
 *  publicShareUrl(), which none of the link patterns below match. */
export const SHARE_ONLY_ROUTES = new Set(["/agent/:userId"]);

const LINK_PATTERNS = [
  /\bto="(\/[^"]*)"/g,
  /\bhref="(\/[^"]*)"/g,
  /\bnavigate\(\s*["'`](\/[^"'`]*)["'`]/g,
  /\bto=\{\s*[`"'](\/[^`"']*)[`"']\s*\}/g,
  // MP-498: a path does not have to sit next to `href=` to become one. The four
  // patterns above only see a literal LEXICALLY ADJACENT to a link attribute, so
  // a path that reaches an href through a variable was ungraded — and a
  // FALLBACK is exactly that shape. SeminarPage.tsx held
  //   url: map.get("seminar_meeting_url") || "/seminar/join"
  // which fed href={meetingCfg.data.url} on the public /seminar CTA. That route
  // does not exist, so every anonymous visitor (system_settings is readable
  // TO authenticated only, so the fallback was the LIVE path, not the rare one)
  // landed on <NotFound/>. Measured across all of src/: 4 literals match this
  // shape, 3 were already declared routes, 1 was the bug. Narrow on purpose.
  /(?:\|\||\?\?)\s*["'`](\/[^"'`\s]*)["'`]/g,
];

export function scanFile(file, src, routes, { loose = true } = {}) {
  const dead = [], unprovable = [];
  const lines = stripComments(src).split("\n");
  const seen = new Set();
  lines.forEach((line, idx) => {
    const active = loose ? LINK_PATTERNS : LINK_PATTERNS.slice(0, -1);
    for (const re of [...active, ORIGIN_PATTERN]) {
      for (const m of line.matchAll(new RegExp(re.source, re.flags))) {
        const raw = m[1] ?? "/"; // ORIGIN_PATTERN's group is optional: bare origin = "/"
        if (raw.startsWith("//")) continue; // protocol-relative = external
        const key = `${idx}:${raw}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const interpolated = raw.includes("${");
        let t = raw.split("?")[0].split("#")[0].replace(/\$\{[^}]*\}/g, "X");
        if (t !== "/") t = t.replace(/[.,;:]+$/, "").replace(/\/$/, "");
        const asset = interpolated ? null : assetVerdict(t);
        if (asset === "ok") continue;
        const route = isDeclared(t, routes);
        if (route && re !== ORIGIN_PATTERN && SHARE_ONLY_ROUTES.has(route)) {
          dead.push({ file, line: idx + 1, raw, why: `${route} is the public share page; staff profiles are /dashboard/agent/:id, applicants /dashboard/recruiting?person=` });
          continue;
        }
        if (route) continue;
        if (asset === "missing") { dead.push({ file, line: idx + 1, raw, why: `no such file in ${PUBLIC_DIR}/` }); continue; }
        (interpolated ? unprovable : dead).push({ file, line: idx + 1, raw });
      }
    }
  });
  return { dead, unprovable };
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/node_modules|\.git|dist|__pycache__/.test(e.name)) walk(p, acc); }
    else if (/\.(tsx|ts)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

function main() {
  if (!fs.existsSync(ROUTER)) {
    console.error(`❌ cannot read the router at ${ROUTER} — refusing to report a clean tree.`);
    process.exit(1);
  }
  const routes = parseRoutes(fs.readFileSync(ROUTER, "utf8"));
  if (routes.length === 0) {
    console.error(`❌ parsed 0 routes from ${ROUTER}. Either the router changed shape or this guard is broken; either way it cannot vouch for anything.`);
    process.exit(1);
  }
  let dead = [], unprovable = [], scanned = 0;
  // index.html carries the site-wide Organization JSON-LD and is not a .ts file,
  // so the walker below would never see it. Its logo URL was one of the two
  // dead assets this guard was widened to catch — excluding it would have left
  // the guard blind to the very bug that motivated it.
  if (fs.existsSync("index.html")) {
    scanned++;
    const r = scanFile("index.html", fs.readFileSync("index.html", "utf8"), routes, { loose: false });
    dead.push(...r.dead);
    unprovable.push(...r.unprovable);
  }
  for (const root of SCAN_ROOTS) {
    // A configured root that has vanished is a silent loss of coverage, not a
    // pass — the guard would keep printing green over an unscanned tree.
    if (!fs.existsSync(root.dir)) {
      console.error(`❌ scan root ${root.dir} does not exist — refusing to report a clean tree.`);
      process.exit(1);
    }
    for (const f of walk(root.dir)) {
      if (path.normalize(f) === path.normalize(ROUTER)) continue;
      scanned++;
      const r = scanFile(f, fs.readFileSync(f, "utf8"), routes, { loose: root.loose });
      dead.push(...r.dead);
      unprovable.push(...r.unprovable);
    }
  }
  console.log(`dead-internal-links: ${routes.length} declared routes, ${scanned} files scanned across ${SCAN_ROOTS.map((r) => r.dir).join(" + ")}`);
  if (unprovable.length) {
    // Reported as its own outcome, never laundered into pass or fail.
    console.log(`  ${unprovable.length} interpolated target(s) unprovable (target is built at runtime):`);
    for (const u of unprovable) console.log(`    ${u.file}:${u.line}  ${u.raw}`);
  }
  if (dead.length) {
    console.error(`\n❌ ${dead.length} internal link(s) go to the wrong place: an undeclared path, a missing file, or a public share page.`);
    console.error(`   A user clicking these gets a 404 or a "not available" page. Nothing else in this repo can see it:`);
    console.error(`   vercel.json 200s every URL, route-smoke walks a fixed list, and tsc sees only a string.\n`);
    for (const d of dead) console.error(`    ${d.file}:${d.line}  ->  ${d.raw}${d.why ? `   (${d.why})` : ""}`);
    console.error(`\n   Fix the target, or add the route to ${ROUTER}.`);
    process.exit(1);
  }
  console.log("✅ every literal internal link resolves to a declared route.");
}

if (import.meta.url === `file://${process.argv[1]}`) main();
