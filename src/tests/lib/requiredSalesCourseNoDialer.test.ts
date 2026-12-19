import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Training-1 (2026-12-19): lessons 3 and 4 of the required six were ReadyMode how-to lessons that gated 5 and 6.
 * ReadyMode closed our account on 2026-12-10 and Sam ruled no dialer how-to for agents. Two first-shift lessons
 * take their slots, the course stays six (the "6 short lessons" film stays true), and a pass on the lesson that
 * held a slot keeps counting so no learner loses progress.
 */
const MIGRATION = "supabase/migrations/20261219160100_first_shift_lessons_replace_dialer.sql";
const sql = readFileSync(MIGRATION, "utf8");
const READYMODE_LESSONS = ["a8e10000-0000-4000-8000-000000000001", "a8e10000-0000-4000-8000-000000000002"];

function moduleIds(): string[] {
  const body = sql.match(/free_sales_module_ids\(\) returns uuid\[\][\s\S]*?\$\$select array\[([\s\S]*?)\]::uuid\[\]\$\$/);
  expect(body).not.toBeNull();
  return [...(body?.[1] ?? "").matchAll(/'([0-9a-f-]{36})'/g)].map((m) => m[1]);
}

describe("required sales course has no dialer lessons", () => {
  it("keeps exactly six required lessons, none of them a ReadyMode lesson", () => {
    const ids = moduleIds();
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const id of READYMODE_LESSONS) expect(ids).not.toContain(id);
    expect(ids.slice(2, 4)).toEqual(["a8e10000-0000-4000-8000-000000000005", "a8e10000-0000-4000-8000-000000000006"]);
  });

  it("adds two complete lessons: video and poster on disk, transcript, three answerable questions", () => {
    for (const file of ["first-shift-lead", "first-shift-deal"]) {
      expect(sql).toContain(`https://galaxyfinancial.org/media/agent-training/2026-12-19/${file}.mp4`);
      expect(existsSync(`public/media/agent-training/2026-12-19/${file}.mp4`)).toBe(true);
      expect(existsSync(`public/media/agent-training/2026-12-19/${file}.jpg`)).toBe(true);
      const captions = readFileSync(`public/captions/galaxy-${file}.en.vtt`, "utf8");
      expect(captions).not.toMatch(/ready ?mode|\bbreak\b|phone status|background dialing/i);
    }
    const questions = [...sql.matchAll(/\('a8e15000-[^']+'::uuid,'(a8e10000-0000-4000-8000-00000000000[56])'::uuid,'(?:[^']|'')*','(\[[^\n]*?\])'::jsonb,(\d),/g)];
    expect(questions).toHaveLength(6);
    for (const id of ["a8e10000-0000-4000-8000-000000000005", "a8e10000-0000-4000-8000-000000000006"]) {
      expect(questions.filter((q) => q[1] === id)).toHaveLength(3);
    }
    for (const q of questions) {
      const options = JSON.parse(q[2].replace(/''/g, "'")) as string[];
      expect(options.length).toBeGreaterThan(1);
      expect(Number(q[3])).toBeLessThan(options.length);
    }
  });

  it("retires the ReadyMode lessons without touching anyone's progress", () => {
    expect(sql).toMatch(/update public\.onboarding_modules set is_active=false\s+where id in \('a8e10000-0000-4000-8000-000000000001','a8e10000-0000-4000-8000-000000000002'\)/);
    expect(sql).not.toMatch(/(insert into|update|delete from)\s+(public\.onboarding_progress|galaxy_operations\.free_sales_progress)/i);
    expect(sql).not.toMatch(/delete\s+from/i);
    expect(sql).not.toMatch(/net\.http_post|send-|notify-/i);
  });

  it("a pass on the lesson that held a slot still counts for it", () => {
    expect(sql).toMatch(/free_sales_legacy_module\(p_module uuid\)/);
    expect(sql).toMatch(/'a8e10000-0000-4000-8000-000000000005'::uuid then 'a8e10000-0000-4000-8000-000000000001'::uuid/);
    expect(sql).toMatch(/'a8e10000-0000-4000-8000-000000000006'::uuid then 'a8e10000-0000-4000-8000-000000000002'::uuid/);
    expect(sql.match(/p\.module_id in \(f\.id, galaxy_operations\.free_sales_legacy_module\(f\.id\)\)/g)).toHaveLength(2);
  });

  it("names no retired tool in the new lesson copy or the course intro", () => {
    const copy = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    const lessonRows = copy.slice(copy.indexOf("insert into public.onboarding_modules"), copy.indexOf("update public.onboarding_modules set is_active=false"));
    expect(lessonRows.length).toBeGreaterThan(100);
    expect(lessonRows).not.toMatch(/ready ?mode|agentlink|quoter|apex/i);
    expect(sql).toContain("to_jsonb('Your call count for the day'::text)");
    const catalog = readFileSync("src/pages/CourseCatalog.tsx", "utf8");
    expect(catalog).not.toMatch(/the dialer, pipeline|field underwriting/);
    expect(catalog).toContain("Six short lessons in order");
  });
});
