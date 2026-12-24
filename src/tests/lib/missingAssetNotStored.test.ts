import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import handler from "../../../api/missing-asset";

describe("a missing /assets file", () => {
  it("is sent to the missing-asset function", () => {
    const { rewrites } = JSON.parse(readFileSync("vercel.json", "utf8"));
    const rule = rewrites.find((r: { source: string }) => r.source.startsWith("/assets/"));
    expect(rule?.destination).toBe("/api/missing-asset");
  });

  it("answers 404 and tells the browser not to keep it", () => {
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (key: string, value: string) => { headers[key.toLowerCase()] = value; },
      status: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
    };
    handler({}, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(headers["cache-control"]).toBe("no-store");
  });
});
