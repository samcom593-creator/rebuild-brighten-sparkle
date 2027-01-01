import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { PUBLIC_DESCRIPTIONS } from "../src/components/seo/publicDescriptions";

/**
 * One HTML file per public page, so a shared link previews as the page it opens.
 *
 * Messages, Facebook, X and Slack read the raw HTML and never run the app. Every path used to get the same
 * index.html, so a texted /apply link looked like the homepage, and og:url told Facebook it was the homepage.
 * After the build, index.html is copied to dist/pages/<path>.html with only the preview tags and canonical changed;
 * vercel.json sends each path to its copy. <title> and the description meta stay: the app sets those, and hooks that
 * restore the previous value would otherwise put one page's text on another.
 * A new sitemap page needs a title here and its path in vercel.json: src/tests/lib/publicPageHtml.test.ts.
 */
const ORIGIN = "https://galaxyfinancial.org";

const TITLES: Record<string, string> = {
  "/apply": "Apply to Galaxy Financial",
  "/get-licensed": "How to Get Your Life Insurance License",
  "/vsl": "Watch the Galaxy Financial Overview",
  "/schedule-call": "Book a Call with Galaxy Financial",
  "/leads": "Galaxy Leads & Dialer",
  "/dialer": "Galaxy Dialer Access",
  "/agencies": "Build Your Agency on Galaxy",
  "/contact": "Contact Galaxy Financial",
  "/data-deletion": "Delete My Data · Galaxy Financial",
  "/privacy": "Privacy Policy · Galaxy Financial",
  "/terms": "Terms of Service · Galaxy Financial",
  "/disclosures": "Disclosures · Galaxy Financial",
};

const STATES = ["florida", "texas", "california", "georgia", "arizona", "north-carolina", "ohio", "tennessee", "michigan", "pennsylvania"];
const stateName = (slug: string) => slug.replace(/(^|-)([a-z])/g, (_, dash, letter) => (dash ? " " : "") + letter.toUpperCase());

export const PUBLIC_PAGES: Record<string, { title: string; description: string }> = {
  ...Object.fromEntries(Object.entries(TITLES).map(([page, title]) => [page, { title, description: PUBLIC_DESCRIPTIONS[page] }])),
  "/careers": {
    title: "Life Insurance Agent Jobs · Galaxy Financial",
    description: "Remote life insurance sales with Galaxy Financial, licensed or not yet licensed. 1099, commission only. Pick your state and apply.",
  },
  ...Object.fromEntries(STATES.map((slug) => [`/careers/${slug}`, {
    title: `Life Insurance Agent Jobs in ${stateName(slug)}`,
    description: `Sell life insurance remotely from ${stateName(slug)} with Galaxy Financial, licensed or not yet licensed. 1099, commission only.`,
  }])),
};

const escapeAttribute = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** index.html with this page's preview tags. Throws when a tag is missing or doubled, so a head edit cannot quietly undo this. */
export function pageHtml(html: string, page: string) {
  const { title, description } = PUBLIC_PAGES[page];
  const url = ORIGIN + page;
  const tags: Array<[string, string]> = [
    ['<meta property="og:title" content="', title],
    ['<meta property="og:description" content="', description],
    ['<meta property="og:url" content="', url],
    ['<meta name="twitter:title" content="', title],
    ['<meta name="twitter:description" content="', description],
    ['<link rel="canonical" href="', url],
  ];
  return tags.reduce((out, [open, value]) => {
    const parts = out.split(open);
    if (parts.length !== 2) throw new Error(`publicPageHtml: expected one ${open}…"> in index.html, found ${parts.length - 1}`);
    return parts[0] + open + escapeAttribute(value) + parts[1].slice(parts[1].indexOf('"'));
  }, html);
}

export function publicPageHtmlPlugin(): Plugin {
  let dist = "dist";
  let failed = false;
  return {
    name: "galaxy-public-page-html",
    apply: "build",
    configResolved(config) { dist = path.resolve(config.root, config.build.outDir); },
    buildEnd(error) { failed = Boolean(error); },
    closeBundle() {
      if (failed) return;
      const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
      for (const page of Object.keys(PUBLIC_PAGES)) {
        const file = path.join(dist, "pages", `${page}.html`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, pageHtml(html, page));
      }
    },
  };
}
