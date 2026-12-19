/**
 * Settings > Notifications (directive 3, 2026-12-19): no toggle nothing reads.
 * morning_huddle is read by galaxy_checkin_today() (automatic check-in pop-up);
 * deal_celebration by galaxy_operations.first_deal_contacts(). weekly_summary and
 * achievement_alert had no reader anywhere and are not shown.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

describe("notification toggles", () => {
  const settings = read("src/pages/Settings.tsx");
  const items = settings.slice(settings.indexOf("const items: Array<[keyof NotificationState"), settings.indexOf("const update = (key: keyof NotificationState"));

  it("shows only toggles that something reads", () => {
    expect(items).toContain('"morning_huddle", "Morning check-in and huddle reminders"');
    expect(items).toContain('"deal_celebration"');
    expect(items).not.toContain('["weekly_summary"');
    expect(items).not.toContain('["achievement_alert"');
    expect(items).not.toContain("money alert");
  });

  it("the morning toggle has a database reader", () => {
    const sql = read("supabase/migrations/20261219210100_agent_rhythm_checkin_for_all.sql");
    expect(sql).toContain("coalesce(p.morning_huddle, true) into v_prompt");
    expect(read("src/components/celebrations/MorningCheckin.tsx")).toContain("!s.prompt");
  });
});
