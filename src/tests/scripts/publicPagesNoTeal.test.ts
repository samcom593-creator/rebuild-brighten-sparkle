import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

/**
 * Public pages must not use the old teal palette. /leads kept two teal main buttons for weeks after the
 * Galaxy rebrand because the color checks only look for raw hex and the old gold, not Tailwind class names.
 * Pages come from the router, so a new public route is covered the day it is added.
 */
const app = readFileSync("src/App.tsx", "utf8");
const loaded = [...app.matchAll(/(?:const|import)\s+(\w+)\s*(?:=[^\n;]*?import\(\s*|from\s*)["'](?:\.|@)\/(pages\/[\w/-]+)["']/g)].map(
  (m): [string, string] => [m[1], `src/${m[2]}.tsx`],
);
const files = new Map(loaded);
// `const Apply = lazy(loadApply)`: the import sits in a shared loader.
for (const [, page, loader] of app.matchAll(/const\s+(\w+)\s*=\s*lazy\((\w+)\)/g)) {
  const file = files.get(loader);
  if (file) files.set(page, file);
}
const publicPages = [...app.matchAll(/<Route\s+path="(\/[^"]*)"\s+element=\{<(\w+)/g)]
  .filter(([, path]) => !/^\/(dashboard|admin)(\/|$)/.test(path))
  .flatMap(([, path, component]) => {
    const file = files.get(component);
    return file && existsSync(file) ? [{ path, file }] : [];
  });
const teal = (source: string) =>
  source.split("\n").flatMap((line, i) => (/(?<![\w])(?:[a-z-]+:)*(?:bg|text|border|from|via|to|ring|shadow|fill|stroke)-teal-\d/.test(line) ? [i + 1] : []));

describe("public pages use the Galaxy palette", () => {
  it("finds the public pages in the router", () => {
    const paths = publicPages.map((p) => p.path);
    expect(paths).toEqual(expect.arrayContaining(["/leads", "/apply", "/get-licensed", "/contact"]));
  });

  it("spots a teal class", () => {
    expect(teal('a\n<b className="hover:from-teal-600" />')).toEqual([2]);
    expect(teal('<b className="bg-primary text-primary" />')).toEqual([]);
  });

  it("has no teal class on any public page", () => {
    const hits = publicPages.flatMap(({ path, file }) => teal(readFileSync(file, "utf8")).map((n) => `${path} ${file}:${n}`));
    expect([...new Set(hits)]).toEqual([]);
  });
});
