import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { parseRoutes, scanFile } from "../../../scripts/check-dead-internal-links.mjs";

const routes = parseRoutes(readFileSync("src/App.tsx", "utf8"));
// Split so the guard, which also scans this folder, does not read the fixtures as links.
const SHARE = "/agent";
const dead = (src: string) => scanFile("x.tsx", src, routes).dead;

describe("public agent page links", () => {
  it("rejects an in-app link to the public share page", () => {
    expect(dead("<Link to={`" + SHARE + "/${row.application_id}`}>Open</Link>")).toHaveLength(1);
    expect(dead("<Link to={`" + SHARE + "/${selected.agent_id}`}>Open</Link>")[0].why).toContain("/dashboard/agent/:id");
    expect(dead("navigate(`" + SHARE + "/${id}`)")).toHaveLength(1);
  });

  it("allows staff routes and the copied share link", () => {
    expect(dead("<Link to={`/dashboard/agent/${a.id}`}>Open</Link>")).toEqual([]);
    expect(dead("<Link to={`/dashboard/recruiting?person=${encodeURIComponent(a.id)}`}>Open</Link>")).toEqual([]);
    expect(dead("return publicShareUrl(`/agent/${userId}`);")).toEqual([]);
    expect(dead('const u = "https://galaxyfinancial.org/agent/00000000-0000-4000-8000-000000000001";')).toEqual([]);
  });
});
