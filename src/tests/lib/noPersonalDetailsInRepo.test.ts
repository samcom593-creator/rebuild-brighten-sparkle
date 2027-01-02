import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Seed files and release notes use placeholder people. A real list belongs in the database.
const WATCHED = ["supabase/migrations", "src/data"];
const PERSONAL = /[a-z0-9._%+-]+@(?:gmail|yahoo|icloud|hotmail|outlook|aol|live|msn|me|proton|protonmail)\.[a-z]{2,}/gi;

// Addresses the site's own rules name on purpose, plus made-up examples.
const ALLOWED = new Set([
  "sam.com593@gmail.com",
  "milver.taca@gmail.com",
  "level8financial@gmail.com",
  "apalejohnray@gmail.com",
  "altolifefinancial@gmail.com",
  "name@gmail.com",
  "a@gmail.com",
]);

export const personalEmails = (text: string) =>
  (text.match(PERSONAL) ?? []).map((e) => e.toLowerCase()).filter((e) => !ALLOWED.has(e));

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

describe("seed files use placeholder people", () => {
  it("finds a personal address and ignores the allowed ones", () => {
    expect(personalEmails("('Some.One@Gmail.com','sam.com593@gmail.com','x@example.invalid')")).toEqual(["some.one@gmail.com"]);
  });

  it("has none in migrations or site data", () => {
    const found = WATCHED.flatMap(files)
      .map((path) => ({ path, count: personalEmails(readFileSync(path, "utf8")).length }))
      .filter((f) => f.count > 0);
    // Counts only, so a failure never prints an address in the log.
    expect(found).toEqual([]);
  });
});
