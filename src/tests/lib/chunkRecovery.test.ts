import { describe, expect, it } from "vitest";
import { isChunkLoadError } from "@/lib/chunkRecovery";

describe("isChunkLoadError", () => {
  it("recognises a stale chunk that React.lazy received as undefined, in Chrome and Safari wording", () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'default')"))).toBe(true);
    expect(isChunkLoadError(new TypeError("undefined is not an object (evaluating 's._result.default')"))).toBe(true);
  });

  it("still recognises the network failures it caught before", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/a.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/b.css"))).toBe(true);
  });

  it("leaves ordinary errors to the normal error screen", () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'waiting')"))).toBe(false);
  });
});

describe("refreshFailedChunkHttpCache", () => {
  it("re-fetches the failed chunk and its static imports past the HTTP cache (cached immutable 404, 2026-12-23)", async () => {
    const { refreshFailedChunkHttpCache } = await import("@/lib/chunkRecovery");
    const { vi } = await import("vitest");
    const origin = window.location.origin;
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      const body = url.endsWith("/Shell-abc.js")
        ? 'import{a}from"./vendor-x1.js";import"./side-y2.js";const p=()=>import("./lazy-z3.js")'
        : "";
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const done = await refreshFailedChunkHttpCache(
        new TypeError(`Failed to fetch dynamically imported module: ${origin}/assets/Shell-abc.js`),
      );
      expect(done).toEqual(expect.arrayContaining([
        `${origin}/assets/Shell-abc.js`, `${origin}/assets/vendor-x1.js`, `${origin}/assets/side-y2.js`,
      ]));
      expect(calls.every(([, init]) => init?.cache === "no-cache")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("never fetches another origin or a non-asset path", async () => {
    const { refreshFailedChunkHttpCache } = await import("@/lib/chunkRecovery");
    const { vi } = await import("vitest");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(await refreshFailedChunkHttpCache(new TypeError("Failed to fetch dynamically imported module: https://evil.test/assets/a.js"))).toEqual([]);
      expect(await refreshFailedChunkHttpCache(new TypeError(`Failed to fetch dynamically imported module: ${window.location.origin}/api/a.js`))).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
