import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };
const config = JSON.parse(readFileSync(resolve(__dirname, "../../../vercel.json"), "utf8")) as { headers: HeaderRule[] };

const cacheControl = (source: string) =>
  config.headers.find((rule) => rule.source === source)?.headers.find((h) => h.key.toLowerCase() === "cache-control")?.value;

// 2026-12-19: the page and the version probe relied on Vercel's unwritten default. The page must be revalidated on
// every open (it names the live build's chunks) and /version.json is how open tabs learn a deploy happened.
describe("cache headers for the page and the build probe", () => {
  it.each(["/", "/index.html", "/version.json"])("%s is revalidated on every request", (source) => {
    const value = cacheControl(source);
    expect(value).toContain("max-age=0");
    expect(value).toContain("must-revalidate");
    // no-store would also stop the CDN from caching the page, for no gain.
    expect(value).not.toContain("no-store");
  });

  it("keeps content-hashed assets immutable", () => {
    expect(cacheControl("/assets/(.*)")).toBe("public, max-age=31536000, immutable");
  });
});
