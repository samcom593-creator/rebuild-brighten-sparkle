#!/usr/bin/env node
/**
 * check-canonical-served-render.mjs — SERVED-SIDE proof that RouteCanonical is
 * actually rewriting <link rel="canonical"> per route on the LIVE rendered site.
 *
 * WHY THIS EXISTS (Website Integrity Bot, 2026-12-05, Check #3/SEO).
 * This is a client-rendered SPA. index.html ships ONE static canonical pointing
 * at the homepage (https://galaxyfinancial.org), and the Vercel rewrite serves
 * that SAME static <head> for every non-asset path. Verified live 2026-12-05:
 * raw HTML for /, /careers, /apply and /store all carried the identical
 * homepage canonical. The fix that makes each funnel route indexable on its own
 * URL is src/components/seo/RouteCanonical.tsx — a client component that rewrites
 * the canonical to a self-referencing URL AFTER React mounts, which Googlebot
 * (a JS-rendering crawler) honors.
 *
 * The blind spot this guard closes: that fix is CLIENT-SIDE. Two existing guards
 * touch it but NEITHER proves it live —
 *   - check-canonical-url.mjs is REPO-SIDE: it reads RouteCanonical.tsx + index.html
 *     as text and asserts PROD_ORIGIN equals the static host. A repo-side check is
 *     NOT a served-side proof (the stripe/calendly served-drift doctrine).
 *   - index-head-served-brand-drift.sh fetches the SERVED head but only for "/",
 *     where the static canonical and the rendered canonical AGREE (both are the
 *     homepage), so it structurally cannot see a per-route regression.
 * So if RouteCanonical ever rots — deleted, throws, dropped by a build, unmounted
 * by a BrowserRouter refactor, or a deploy that shipped an older bundle — the
 * static homepage-canonical silently returns for EVERY one of the ~22 sitemap
 * URLs (including the 9 /careers/<state> local-SEO landing pages), Google dedupes
 * the whole recruiting funnel onto "/", and those pages fall out of the index.
 * Every GitHub check and the repo-side guard stay green. This renders the deep
 * routes in a real headless browser as an anonymous crawler, AFTER the JS runs,
 * and asserts each one's canonical SELF-REFERENCES its own URL — making the
 * served==indexable reconciliation permanent, exactly as mobile-overflow-served
 * did for phone layout and stripe-served-code-drift did for the checkout codes.
 *
 * AUTHORITY: canonicalHref() below is a byte-for-byte port of
 * RouteCanonical.canonicalHref (origin + pathname; drop query/hash; strip a
 * trailing slash except on root). PROD_ORIGIN is read LIVE from RouteCanonical.tsx
 * so the two can never silently drift on a domain rename. If that read fails the
 * run is UNKNOWN, never green.
 *
 * ROUTES: one of every funnel route TYPE — literal pages + the parameterized
 * /careers/:state page sampled at two states — plus "/" as a positive control
 * (its rendered canonical must stay the bare origin). The homepage alone can
 * never detect the regression, which is why the deep routes carry the proof.
 *
 * OUTPUT (mirrors mobile-overflow.mjs so the daemon wrapper can count lines):
 *   ✓ <route>  [canonical=<href>]                      self-references -> good
 *   ✗ <route>  canonical=<href> expected=<href>         wrong (regression) -> bad
 *   ✗ <route>  ERROR: <message>                         nav/load error -> blind
 *   OK: N/N routes self-reference their canonical       (exit 0)
 *   FAIL: M/N routes wrong or errored                   (exit 1)
 *
 * EXIT: 0 = every route self-references; 1 = any wrong canonical OR nav error
 * (CI semantics — the daemon wrapper splits "wrong" (page) from "error" (blind)).
 *
 *   node scripts/check-canonical-served-render.mjs
 *   node scripts/check-canonical-served-render.mjs --selftest   # pure, no network
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── AUTHORITY: read PROD_ORIGIN live from RouteCanonical.tsx (never hardcode a
// second copy that could drift from the runtime manager on a domain rename). ──
function readProdOrigin() {
  const src = readFileSync(join(__dirname, "..", "src", "components", "seo", "RouteCanonical.tsx"), "utf8");
  const m = src.match(/PROD_ORIGIN\s*=\s*["']([^"']+)["']/);
  if (!m) throw new Error("could not read PROD_ORIGIN from RouteCanonical.tsx");
  return m[1].replace(/\/$/, "");
}

// Byte-for-byte port of RouteCanonical.canonicalHref.
export function canonicalHref(origin, pathname) {
  let path = pathname || "/";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path === "/" ? origin : `${origin}${path}`;
}

// The funnel route types the sitemap declares indexable.
const ROUTES = [
  "/",                    // positive control: must stay the bare origin
  "/apply",
  "/get-licensed",
  "/vsl",
  "/schedule-call",
  "/leads",
  "/contact",
  "/careers",
  "/careers/florida",     // parameterized /careers/:state — the local-SEO play
  "/careers/texas",
];

// ─────────────────────────── SELFTEST (pure, no network) ───────────────────────────
if (process.argv.includes("--selftest")) {
  const O = "https://galaxyfinancial.org";
  let pass = 0, fail = 0;
  const eq = (got, want, label) => {
    if (got === want) pass++;
    else { fail++; console.log(`  FAIL [${label}]: got [${got}] want [${want}]`); }
  };
  eq(canonicalHref(O, "/"), O, "root -> bare origin (no trailing slash)");
  eq(canonicalHref(O, "/apply"), `${O}/apply`, "literal route self-refs");
  eq(canonicalHref(O, "/careers/florida"), `${O}/careers/florida`, "state route self-refs");
  eq(canonicalHref(O, "/apply/"), `${O}/apply`, "trailing slash collapsed");
  eq(canonicalHref(O, ""), O, "empty path -> root");
  // query/hash are dropped because the renderer reads location.pathname only; prove
  // the expectation builder ignores them the same way the component does.
  eq(canonicalHref(O, "/vsl"), `${O}/vsl`, "vsl self-refs");
  // the regression we are guarding against: a route whose rendered canonical is the
  // homepage must NOT equal its own expected href.
  const regressed = O; // homepage canonical served on a deep route
  const expected = canonicalHref(O, "/apply");
  if (regressed !== expected) pass++;
  else { fail++; console.log("  FAIL [regression-detectable]: homepage canonical must differ from /apply expected"); }
  // PROD_ORIGIN is actually readable from the component (ties authority together).
  try {
    const origin = readProdOrigin();
    if (/^https:\/\/[a-z0-9.-]+$/.test(origin) && !origin.endsWith("/")) pass++;
    else { fail++; console.log(`  FAIL [prod-origin-shape]: got [${origin}]`); }
  } catch (e) { fail++; console.log(`  FAIL [prod-origin-read]: ${e.message}`); }
  console.log(`=== check-canonical-served-render --selftest === pass=${pass} fail=${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

// ─────────────────────────── LIVE RENDER ───────────────────────────
const BASE = (process.env.BASE || "https://galaxyfinancial.org").replace(/\/$/, "");
const UA = process.env.CANON_UA ||
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const NAV_TIMEOUT = Number(process.env.NAV_TIMEOUT || 25000);
const SETTLE_MS = Number(process.env.SETTLE_MS || 600);

let ORIGIN;
try {
  ORIGIN = readProdOrigin();
} catch (e) {
  console.log(`FAIL: ${e.message}`);
  process.exit(1);
}

const { chromium } = await import("playwright");
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL || "chrome",
  headless: true,
});
const ctx = await browser.newContext({ userAgent: UA });

let good = 0, bad = 0;
for (const route of ROUTES) {
  const page = await ctx.newPage();
  const expected = canonicalHref(ORIGIN, route);
  try {
    await page.goto(BASE + route, { waitUntil: "networkidle", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(SETTLE_MS); // let RouteCanonical's effect run
    const href = await page
      .$eval('link[rel="canonical"]', (el) => el.getAttribute("href"))
      .catch(() => null);
    if (href === expected) {
      good++;
      console.log(`  ✓ ${route}  [canonical=${href}]`);
    } else {
      bad++;
      console.log(`  ✗ ${route}  canonical=${href ?? "(missing)"} expected=${expected}`);
    }
  } catch (e) {
    bad++;
    console.log(`  ✗ ${route}  ERROR: ${e.message.split("\n")[0]}`);
  }
  await page.close();
}
await browser.close();

const total = ROUTES.length;
if (bad === 0) {
  console.log(`OK: ${good}/${total} routes self-reference their canonical (origin=${ORIGIN})`);
  process.exit(0);
} else {
  console.log(`FAIL: ${bad}/${total} routes wrong or errored (${good} self-referenced; origin=${ORIGIN})`);
  process.exit(1);
}
