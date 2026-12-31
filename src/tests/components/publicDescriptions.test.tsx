import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RouteCanonical } from "@/components/seo/RouteCanonical";
import { PUBLIC_DESCRIPTIONS } from "@/components/seo/publicDescriptions";

const SITE = "one line for the whole site";
const shown = () => document.head.querySelector<HTMLMetaElement>('meta[name="description"]')?.content;

describe("public page descriptions", () => {
  beforeEach(() => { document.head.innerHTML = `<meta name="description" content="${SITE}">`; });
  afterEach(cleanup);

  it("covers every sitemap page that does not write its own", () => {
    const paths = [...readFileSync("public/sitemap.xml", "utf8").matchAll(/<loc>https:\/\/[^/<]+([^<]*)<\/loc>/g)]
      .map((m) => m[1] || "/").filter((p) => p !== "/" && !p.startsWith("/careers"));
    expect(paths.length).toBeGreaterThan(5);
    expect(paths.filter((p) => !PUBLIC_DESCRIPTIONS[p])).toEqual([]);
  });

  it("is different on every page and short enough to show whole", () => {
    const all = Object.values(PUBLIC_DESCRIPTIONS);
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((d) => d.length < 50 || d.length > 160)).toEqual([]);
  });

  it("follows the route and puts the site line back on pages without an entry", () => {
    render(<MemoryRouter initialEntries={["/apply/"]}><RouteCanonical /><Link to="/contact">c</Link><Link to="/careers">j</Link></MemoryRouter>);
    expect(shown()).toBe(PUBLIC_DESCRIPTIONS["/apply"]);
    fireEvent.click(screen.getByText("c"));
    expect(shown()).toBe(PUBLIC_DESCRIPTIONS["/contact"]);
    fireEvent.click(screen.getByText("j"));
    expect(shown()).toBe(SITE);
  });
});
