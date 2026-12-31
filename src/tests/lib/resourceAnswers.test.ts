import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESOURCE_ANSWERS, RESOURCE_TOPICS, searchResourceAnswers } from "@/lib/resourceAnswers";

const app = readFileSync("src/App.tsx", "utf8");

describe("Resources answers", () => {
  it("every link opens a real page", () => {
    for (const a of RESOURCE_ANSWERS) for (const l of a.links) {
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
  it("answers dialer questions with Galaxy Dialer and never the closed one", () => {
    expect(JSON.stringify(RESOURCE_ANSWERS)).not.toMatch(/ready ?mode/i);
    expect(searchResourceAnswers("which dialer").map((a) => a.a).join()).toContain("Galaxy Dialer");
  });
  it("/dashboard/resources is its own page, not a redirect to Training", () => {
    expect(app).toContain('path="/dashboard/resources" element={<ProtectedRoute><Resources /></ProtectedRoute>}');
  });
});
