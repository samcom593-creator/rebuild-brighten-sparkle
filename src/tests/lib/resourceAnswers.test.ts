import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESOURCE_ANSWERS, RESOURCE_TOPICS, searchResourceAnswers } from "@/lib/resourceAnswers";

const app = readFileSync("src/App.tsx", "utf8");

describe("Resources answers", () => {
  it("every link opens a real page", () => {
    for (const a of RESOURCE_ANSWERS) for (const l of a.links) {
      if (l.external) {
        expect(l.to, `${a.q} -> ${l.to}`).toMatch(/^(mailto:|https:\/\/)/);
        continue;
      }
      const path = l.to.split("?")[0];
      expect(app.includes(`path="${path}"`), `${a.q} -> ${l.to}`).toBe(true);
    }
  });
  it("every answer has a known topic and a next step", () => {
    for (const a of RESOURCE_ANSWERS) {
      expect(RESOURCE_TOPICS as readonly string[]).toContain(a.topic);
      expect(a.links.length).toBeGreaterThan(0);
    }
  });
  it("search needs every word, any case", () => {
    expect(searchResourceAnswers("MY LEADS empty").map((a) => a.q)).toContain("My Leads is empty. Why?");
    expect(searchResourceAnswers("flip state").length).toBeGreaterThan(0);
    expect(searchResourceAnswers("zzzz")).toEqual([]);
    expect(searchResourceAnswers("  ")).toHaveLength(RESOURCE_ANSWERS.length);
  });
  it("carries no dialer how-to until the new dialer is in", () => {
    expect(JSON.stringify(RESOURCE_ANSWERS)).not.toMatch(/readymode|dialer/i);
  });
  it("sends licensing questions to the page that has the steps and the video", () => {
    // /resources/licensing has neither; the steps, the course link and the licensing video live on /get-licensed.
    for (const a of RESOURCE_ANSWERS) {
      if (a.topic !== "Licensing + contracting" || !/steps|video/i.test(a.a)) continue;
      expect(a.links.map((l) => l.to), a.q).toContain("/get-licensed");
    }
    const resources = readFileSync("src/pages/Resources.tsx", "utf8");
    expect(resources).toContain('{ label: "Get licensed", to: "/get-licensed" }');
    expect(resources).not.toContain('"/resources/licensing"');
  });
  it("turns an address the agent must email into a link, not plain text", () => {
    for (const a of RESOURCE_ANSWERS) {
      for (const email of a.a.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) {
        expect(a.links.some((l) => l.external && l.to.startsWith(`mailto:${email}`)), `${a.q} -> ${email}`).toBe(true);
      }
    }
    expect(readFileSync("src/pages/Resources.tsx", "utf8")).toContain("l.external");
  });
  it("never prints comp, commission levels or advance rates to agents", () => {
    // Directive 2 (2026-12-18): no comp, commission or advance-rate mechanics on agent screens.
    const text = RESOURCE_ANSWERS.map((a) => a.a).join(" ");
    expect(text).not.toMatch(/\bcomp\b|comp level|advance rate|below you|\d+\s*%/i);
  });
  it("/dashboard/resources is its own page, not a redirect to Training", () => {
    expect(app).toContain('path="/dashboard/resources" element={<ProtectedRoute><Resources /></ProtectedRoute>}');
  });
});
