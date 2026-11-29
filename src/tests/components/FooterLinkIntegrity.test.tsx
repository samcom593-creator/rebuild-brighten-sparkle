/**
 * FooterLinkIntegrity.test.tsx
 *
 * The landing <Footer> renders on every public page. Its links can silently rot
 * in two ways a Lovable/SPA regen would never surface to a human:
 *
 *   1. Anchor links (href="#agency-system" ...) scroll to a <section id="...">.
 *      Rename/drop that section id and the footer link becomes a scroll-to-nothing
 *      dead CTA — invisible to the route-liveness guard (routes != in-page anchors).
 *   2. Internal route links (to="/privacy" ...) must resolve to a declared route in
 *      App.tsx. A renamed/removed route turns a footer link into a client-side 404.
 *
 * This test reconciles the LIVE Footer source against reality so neither can ship.
 * It is intentionally source-driven (not a render snapshot) so it catches the leak
 * at the exact surface that breaks: the id/route the footer actually points at.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");

const footer = read("components/landing/Footer.tsx");
const app = read("App.tsx");

/** Every .tsx under src/, recursively — the universe a section id could live in. */
function allTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "tests" || entry.name === "node_modules") continue;
      out.push(...allTsx(full));
    } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

const SECTION_IDS: Set<string> = (() => {
  const ids = new Set<string>();
  const idRe = /id=["'`]([A-Za-z0-9_-]+)["'`]/g;
  for (const file of allTsx(SRC)) {
    const txt = fs.readFileSync(file, "utf8");
    let m: RegExpExecArray | null;
    while ((m = idRe.exec(txt)) !== null) ids.add(m[1]);
  }
  return ids;
})();

/** Footer anchor hrefs: href="#x" -> "x" */
const anchorTargets = Array.from(footer.matchAll(/href=["']#([A-Za-z0-9_-]+)["']/g)).map((m) => m[1]);

/** Footer internal route links: to="/x" (ignores dynamic to={expr} like applyHref). */
const routeLinks = Array.from(footer.matchAll(/\bto=["'](\/[A-Za-z0-9/_-]*)["']/g)).map((m) => m[1]);

describe("Footer link integrity (every public page footer)", () => {
  it("has the anchor + route links we expect (guard self-sanity — regen that empties the footer fails loudly)", () => {
    // If the footer is ever regenerated into something with zero anchors AND zero
    // internal routes, the two reconciliation tests below would vacuously pass.
    expect(anchorTargets.length).toBeGreaterThanOrEqual(4);
    expect(routeLinks.length).toBeGreaterThanOrEqual(4);
  });

  it.each(["agency-system", "benefits", "earnings", "receipts"])(
    "anchor #%s is still a declared target in the footer",
    (id) => {
      expect(anchorTargets).toContain(id);
    },
  );

  it("every footer anchor scrolls to a real <section id> somewhere in src (no scroll-to-nothing)", () => {
    const dead = anchorTargets.filter((id) => !SECTION_IDS.has(id));
    expect(dead, `Footer anchors with no matching id= in src: ${dead.join(", ")}`).toEqual([]);
  });

  it("every footer internal route link is a declared route in App.tsx (no client-side 404)", () => {
    const missing = routeLinks.filter((p) => !app.includes(`path="${p}"`));
    expect(missing, `Footer routes not declared in App.tsx: ${missing.join(", ")}`).toEqual([]);
  });
});
