import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const ROOT = resolve(__dirname, "../../..");

function runtimeRoutes() {
  const source = ts.createSourceFile("vite.config.ts", readFileSync(resolve(ROOT, "vite.config.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  let initializer: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "runtimeCaching") initializer = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!initializer) throw new Error("No runtime cache configuration found");
  const compiled = ts.transpileModule(`(${initializer.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  return runInNewContext(compiled.outputText) as Array<{
    urlPattern: (input: { request: Pick<Request, "mode">; url: URL; sameOrigin: boolean }) => boolean;
    handler: string;
    options?: { cacheName?: string; networkTimeoutSeconds?: number; plugins?: Array<Record<string, (input: { response?: Response }) => Promise<unknown>>> };
  }>;
}

/** What the browser sends when a person opens or reloads a page. */
const pageOpen = (href: string) => {
  const url = new URL(href);
  return { request: { mode: "navigate" as RequestMode }, url, sameOrigin: url.origin === "https://galaxyfinancial.org" };
};

describe("service worker account and media isolation", () => {
  it("never intercepts authenticated API or storage range requests with a URL-keyed cache", () => {
    const routes = runtimeRoutes();
    const base = "https://xrzweoneiieddzxogewk.supabase.co";
    for (const path of ["/rest/v1/deals?select=*", "/auth/v1/user", "/functions/v1/lead-recording-url", "/storage/v1/object/public/training-videos/lesson.mp4", "/storage/v1/object/sign/recordings/private.mp4?token=synthetic"]) {
      const url = new URL(path, base);
      const request = new Request(url, { headers: { Authorization: "Bearer synthetic-account-a", Range: "bytes=0-1023" } });
      expect(routes.some((route) => route.urlPattern({ request, url, sameOrigin: false })), path).toBe(false);
    }
    // This is a synthetic same-origin chunk, not a published production asset.
    const asset = new URL("https://app.example.test/assets/route-synthetic.js");
    expect(routes.find((route) => route.urlPattern({ request: new Request(asset), url: asset, sameOrigin: true }))?.handler).toBe("CacheFirst");
  });

  it("removes the old private-response cache on worker activation without clearing static assets", async () => {
    const listeners = new Map<string, (event: { waitUntil: (work: Promise<unknown>) => void }) => void>();
    const remove = vi.fn().mockResolvedValue(true);
    runInNewContext(readFileSync(resolve(ROOT, "public/sw-push.js"), "utf8"), {
      self: { addEventListener: (name: string, listener: (event: { waitUntil: (work: Promise<unknown>) => void }) => void) => listeners.set(name, listener) },
      caches: { delete: remove },
    });
    let work: Promise<unknown> | undefined;
    listeners.get("activate")!({ waitUntil: (pending) => { work = pending; } });
    await work;
    expect(remove).toHaveBeenCalledExactlyOnceWith("supabase-rest");
  });

  // 2026-12-19: every page open used to be answered from the index.html precached at install, so after a deploy a
  // cold load or PWA launch booted the previous build and its route chunks 404'd (410 stale-chunk rows in 14 days).
  it("opens app pages from the network first and keeps one offline copy of the page", async () => {
    const routes = runtimeRoutes();
    const routeFor = (href: string) => routes.find((route) => route.urlPattern(pageOpen(href)));
    for (const href of ["https://galaxyfinancial.org/", "https://galaxyfinancial.org/dashboard?source=pwa", "https://galaxyfinancial.org/dashboard/my-leads"]) {
      const route = routeFor(href);
      expect(route?.handler, href).toBe("NetworkFirst");
      expect(route?.options?.cacheName).toBe("apex-shell");
      expect(route?.options?.networkTimeoutSeconds).toBe(3);
    }
    const plugin = routeFor("https://galaxyfinancial.org/dashboard")!.options!.plugins![0];
    // Every route is the same index.html, so any route can open offline from the last one fetched.
    expect(await plugin.cacheKeyWillBeUsed({})).toBe("/__galaxy-shell");
    const html = new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    expect(await plugin.cacheWillUpdate({ response: html })).toBe(html);
    expect(await plugin.cacheWillUpdate({ response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) })).toBeNull();
    expect(await plugin.cacheWillUpdate({ response: new Response("<!doctype html>", { status: 404, headers: { "content-type": "text/html" } }) })).toBeNull();
  });

  it("leaves recovery reloads, api calls, files and other sites to the browser", () => {
    const routes = runtimeRoutes();
    for (const href of [
      "https://galaxyfinancial.org/dashboard?_apex_refresh=mx1",
      "https://galaxyfinancial.org/login?_freshv=1766100000000",
      "https://galaxyfinancial.org/api/healthz",
      "https://galaxyfinancial.org/media/agent-training/lesson-1.mp4",
      "https://galaxyfinancial.org/sitemap.xml",
      "https://calendly.com/galaxy/call",
    ]) {
      expect(routes.some((route) => route.urlPattern(pageOpen(href))), href).toBe(false);
    }
  });
});
