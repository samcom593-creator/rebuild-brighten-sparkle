import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { catalogBrand } from "@/lib/apexResourcesHub";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

// The five library items the live content API serves (2026-12-19), as LibraryTab searches them.
const LIBRARY = [
  "The Long Game How Residual Income Works in Life Insurance",
  "APEX Agent Playbook The official APEX playbook",
  "Needs Analysis Quiz A quick client needs-analysis quiz",
  "Apex Script 3.0 — Senior Benefits The current Senior State Benefits / life insurance phone script",
  "Apex Script — Veterans (VA Benefits) The veteran burial-coverage opener",
].map((t) => catalogBrand(t).toLowerCase());

describe("Training deep links land on the right tab and item", () => {
  it("course pages go back to the tab the courses render under", () => {
    const course = read("src/pages/TrainingHubCourse.tsx");
    expect(course).not.toContain("tab=courses");
    expect(course.match(/\$\{TRAINING_ROUTES\.home\}\?tab=library/g)).toHaveLength(2);
    const hub = read("src/pages/TrainingHub.tsx");
    expect(hub).toContain('rawTab === "courses" ? "library" : rawTab');
  });

  it("every Training Index quick pick opens the library already filtered to an item that exists", () => {
    const index = read("src/pages/TrainingIndex.tsx");
    const picks = index.slice(index.indexOf("const QUICK_PICKS"), index.indexOf("export default"));
    expect(picks).not.toContain("/dashboard/training-hub");
    const queries = [...picks.matchAll(/librarySearch\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(queries).toHaveLength(5);
    for (const q of queries) {
      expect(LIBRARY.filter((hay) => hay.includes(q.toLowerCase())), q).toHaveLength(1);
    }
    expect(index).toContain("`${TRAINING_ROUTES.home}?tab=library&q=${encodeURIComponent(query)}`");
  });

  it("makes no popularity claim it cannot back", () => {
    expect(read("src/pages/TrainingIndex.tsx")).not.toMatch(/agents open most/i);
  });
});
