import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isDialerOwner } from "@/lib/samOnly";

it.each(["71826bba-5577-4810-a226-1f6f2ad5288a", "811fc5f4-05f4-446e-a916-445ce7fd051f"])(
  "requires both an owner login and its admin role", (id) => {
    expect(isDialerOwner(id, true)).toBe(true);
    expect(isDialerOwner(id, false)).toBe(false);
    expect(isDialerOwner("other", true)).toBe(false);
    expect(isDialerOwner(undefined, true)).toBe(false);
  },
);

it("groups by Phoenix day and hour and counts only posted sales", () => {
  const sql = readFileSync("supabase/migrations/20261230082532_dialer_day_rollup.sql", "utf8");
  expect(sql).toContain("not public.is_owner()");
  expect(sql).toContain("d.posted_at at time zone 'America/Phoenix'");
  expect(sql).not.toMatch(/d\.(submitted_at|created_at)/);
  expect(sql).toContain("d.duplicate_of_deal_id is null");
  expect(sql).toContain("from c group by d");
  expect(sql).toContain("left join hours t using(h)");
});
