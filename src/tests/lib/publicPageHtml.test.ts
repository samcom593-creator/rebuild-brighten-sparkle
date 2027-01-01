import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PUBLIC_PAGES, pageHtml } from "../../../config/publicPageHtml";

const index = readFileSync("index.html", "utf8");
const tag = (html: string, selector: string) =>
  new DOMParser().parseFromString(html, "text/html").head.querySelector(selector);

describe("link previews of public pages", () => {
  it("covers every sitemap page except the homepage", () => {
    const paths = [...readFileSync("public/sitemap.xml", "utf8").matchAll(/<loc>https:\/\/[^/<]+([^<]*)<\/loc>/g)]
      .map((m) => m[1]).filter((p) => p && p !== "/");
    expect(paths.length).toBeGreaterThan(15);
    expect(paths.filter((p) => !PUBLIC_PAGES[p])).toEqual([]);
  });

  it("sends exactly those paths to their own file, before the catch-all", () => {
    const { rewrites } = JSON.parse(readFileSync("vercel.json", "utf8")) as { rewrites: { source: string; destination: string }[] };
    const at = rewrites.findIndex((r) => r.destination === "/pages/:page.html");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(rewrites.findIndex((r) => r.destination === "/index.html"));
    const pattern = rewrites[at].source.match(/^\/:page\((.+)\)$/)?.[1] ?? "";
    const routed = new RegExp(`^/(?:${pattern})$`);
    expect(Object.keys(PUBLIC_PAGES).filter((p) => !routed.test(p))).toEqual([]);
    // A path routed to a file the build does not write would be a 404.
    expect(["/", "/login", "/apply/success", "/careers/nowhere", "/leads/1", "/applyx"].filter((p) => routed.test(p))).toEqual([]);
    expect(pattern.split("|").map((p) => `/${p}`).sort()).toEqual(Object.keys(PUBLIC_PAGES).sort());
  });

  it("gives each page its own title, text and address and changes nothing else", () => {
    const seen = new Set<string>();
    for (const [page, { title, description }] of Object.entries(PUBLIC_PAGES)) {
      const html = pageHtml(index, page);
      for (const name of ['property="og:', 'name="twitter:']) {
        expect(tag(html, `meta[${name}title"]`)?.getAttribute("content")).toBe(title);
        expect(tag(html, `meta[${name}description"]`)?.getAttribute("content")).toBe(description);
      }
      expect(tag(html, 'meta[property="og:url"]')?.getAttribute("content")).toBe(`https://galaxyfinancial.org${page}`);
      expect(tag(html, 'link[rel="canonical"]')?.getAttribute("href")).toBe(`https://galaxyfinancial.org${page}`);
      expect(html.split("\n").filter((line, i) => line !== index.split("\n")[i])).toHaveLength(6);
      seen.add(title + description);
    }
    expect(seen.size).toBe(Object.keys(PUBLIC_PAGES).length);
  });

  it("stops the build when a preview tag is gone", () => {
    expect(() => pageHtml(index.replace('property="og:title"', 'property="x"'), "/apply")).toThrow(/og:title/);
  });
});
