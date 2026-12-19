import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(resolve(__dirname, "../../main.tsx"), "utf8");

/** The body of the service worker controllerchange listener in main.tsx. */
function controllerChangeHandler(): string {
  const start = main.indexOf('addEventListener("controllerchange"');
  expect(start, "controllerchange listener").toBeGreaterThan(-1);
  const end = main.indexOf("\n  });", start);
  return main.slice(start, end);
}

// 2026-12-19: pages are fetched network-first, so a tab opened after a deploy already runs the live build when the
// new worker takes over. The old handler reloaded it anyway, which lost the agent's place for nothing.
describe("new service worker taking over a tab", () => {
  it("reloads only when the build the tab runs is no longer the one being served", () => {
    const handler = controllerChangeHandler();
    expect(handler).toContain("fetchServedBuildId()");
    expect(handler).toContain("served === __BUILD_ID__");
    expect(handler.indexOf("served === __BUILD_ID__")).toBeLessThan(handler.indexOf("requestDeploymentRefresh"));
  });

  it("still never reloads on a first install", () => {
    expect(controllerChangeHandler()).toContain("if (!hadController || reloading) return;");
  });
});
