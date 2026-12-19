/**
 * Agent morning rhythm (src/lib/agentRhythm.ts, Sam 2026-12-18 directives 2, 5 and 8).
 *
 * Pinned: every active agent can check in (no "credited sale" gate), the huddle is the weekday
 * 10:00 AM Central Slack huddle, a midweek hire is carried into Monday, streaks are positive-only,
 * and the weekend is self-paced (never a live meeting nobody scheduled).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { HUDDLE_LINE, firstWeekPlan, nextHuddle, readCheckinStatus, streakLabel, weekendLine } from "@/lib/agentRhythm";
import { hypePhase, myGoalsLine } from "@/lib/hypeBar";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");
// Central time in December is UTC-6.
const ct = (y: number, m: number, d: number, hour: number, minute = 0) => new Date(Date.UTC(y, m - 1, d, hour + 6, minute));

describe("check-in eligibility", () => {
  const sql = read("supabase/migrations/20261219210100_agent_rhythm_checkin_for_all.sql");
  const fn = sql.slice(sql.indexOf("create or replace function galaxy_operations.checkin_agent"), sql.indexOf("create or replace function public.galaxy_checkin_today"));

  it("admits every active agent login, not only agents with a credited sale", () => {
    expect(fn).not.toContain("v_production_canonical");
    expect(fn).not.toContain("annual_premium");
    expect(fn).toContain("a.status::text = 'active'");
  });

  it("never asks an unlicensed agent for license states", () => {
    expect(fn).toContain("coalesce(a.license_status::text, '') <> 'licensed'");
  });

  it("keeps cached four-argument submits working", () => {
    expect(sql).toContain("p_states text[] default null, p_study integer default null");
  });
});

describe("readCheckinStatus", () => {
  it("reads the RPC payload and drops non-https links", () => {
    const s = readCheckinStatus({ eligible: true, done: false, day: "2026-12-17", first_name: " Ana ", needs_states: false,
      licensed: false, streak: 3, hire_day: "2026-12-16", prompt: false, huddle_url: "javascript:alert(1)",
      slack_invite_url: "https://join.slack.com/t/x" });
    expect(s).toMatchObject({ eligible: true, firstName: "Ana", licensed: false, streak: 3, hireDay: "2026-12-16", prompt: false,
      huddleUrl: "", slackInviteUrl: "https://join.slack.com/t/x" });
  });
  it("treats a malformed payload as not asked", () => {
    expect(readCheckinStatus(null).eligible).toBe(false);
    expect(readCheckinStatus({ eligible: true }).prompt).toBe(true);
  });
});

describe("streakLabel", () => {
  it("is positive-only", () => {
    expect(streakLabel(0)).toBeNull();
    expect(streakLabel(1)).toBeNull();
    expect(streakLabel(4)).toBe("4 days in a row");
  });
});

describe("nextHuddle", () => {
  it("counts down to 10:00 AM Central on a weekday morning", () => {
    expect(nextHuddle(ct(2026, 12, 16, 8, 48))).toEqual({ label: "Today at 10:00 AM Central", countdown: "in 1h 12m", startedToday: false });
  });
  it("reads as started during the 10 o'clock hour", () => {
    expect(nextHuddle(ct(2026, 12, 16, 10, 5)).startedToday).toBe(true);
  });
  it("points to tomorrow after a midweek huddle and to Monday from Friday afternoon or the weekend", () => {
    expect(nextHuddle(ct(2026, 12, 16, 14)).label).toBe("Tomorrow at 10:00 AM Central");
    expect(nextHuddle(ct(2026, 12, 18, 14)).label).toBe("Monday at 10:00 AM Central");
    expect(nextHuddle(ct(2026, 12, 19, 9)).label).toBe("Monday at 10:00 AM Central");
    expect(nextHuddle(ct(2026, 12, 20, 9)).label).toBe("Tomorrow, Monday at 10:00 AM Central");
  });
  it("uses the weekday Slack huddle line", () => {
    expect(HUDDLE_LINE).toContain("10:00 AM Central, weekdays, in Slack");
    expect(HUDDLE_LINE).not.toMatch(/Discord|Monday only|Every Monday/);
  });
});

describe("firstWeekPlan", () => {
  it("carries a Wednesday hire into Monday with one step per day", () => {
    const plan = firstWeekPlan("2026-12-16", "2026-12-16", true)!;
    expect(plan.title).toBe("Ready by Monday");
    expect(plan.dayNumber).toBe(1);
    expect(plan.steps.map((s) => s.day)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"]);
    expect(plan.steps[0]).toMatchObject({ when: "Today", href: "/welcome" });
    expect(plan.steps[3].text).toContain("self-paced");
    expect(plan.steps[5].text).toContain("Monday 10:00 AM Central huddle");
  });
  it("gives a Friday hire seen on Saturday the rest of the weekend and Monday", () => {
    const plan = firstWeekPlan("2026-12-18", "2026-12-19", false)!;
    expect(plan.dayNumber).toBe(2);
    expect(plan.steps.map((s) => s.when)).toEqual(["Today", "Tomorrow", "Monday"]);
    expect(plan.steps[0].href).toBe("/get-licensed");
  });
  it("gives a Monday hire the rest of the week", () => {
    const plan = firstWeekPlan("2026-12-14", "2026-12-15", true)!;
    expect(plan.title).toBe("Your first week");
    expect(plan.steps.at(-1)!.day).toBe("2026-12-18");
  });
  it("uses a scheduled weekend session from settings instead of the self-paced line", () => {
    const plan = firstWeekPlan("2026-12-17", "2026-12-19", true, { title: "Saturday live dials, 10 AM Central", url: "https://example.com/s" })!;
    expect(plan.steps[0]).toMatchObject({ text: "Saturday live dials, 10 AM Central", href: "https://example.com/s" });
  });
  it("disappears after the first 7 days", () => {
    expect(firstWeekPlan("2026-12-09", "2026-12-16", true)).toBeNull();
    expect(firstWeekPlan(null, "2026-12-16", true)).toBeNull();
  });
  it("never invents a live weekend meeting", () => {
    const all = [firstWeekPlan("2026-12-16", "2026-12-16", true), firstWeekPlan("2026-12-16", "2026-12-16", false)]
      .flatMap((p) => p!.steps.map((s) => s.text)).join(" ");
    expect(all).not.toMatch(/Saturday (meeting|huddle|call)|Discord/);
  });
});

describe("weekendLine", () => {
  it("shows the self-paced power hour from Friday afternoon through Saturday, and plans Monday on Sunday", () => {
    expect(weekendLine(ct(2026, 12, 18, 9), true)).toBeNull();
    expect(weekendLine(ct(2026, 12, 18, 13), true)!.text).toContain("self-paced");
    expect(weekendLine(ct(2026, 12, 20, 10), true)!.text).toContain("Monday 10:00 AM Central");
  });
});

describe("hype bar", () => {
  it("uses weekend copy on Saturday instead of 'Monday sets the week'", () => {
    expect(hypePhase(new Date(Date.UTC(2026, 11, 19, 15)))).toBe("weekend");
  });
  it("never shows a $0 goal", () => {
    expect(myGoalsLine({ ap: 0, referrals: 0, hires: 0, study: 60 })).toBe("Today: 60 min study");
    expect(myGoalsLine({ ap: 0, referrals: 0, hires: 0 })).toBeNull();
    expect(myGoalsLine({ ap: 3000, referrals: 2, hires: 1 })).toBe("Today: $3K · 2 ref · 1 hire");
    expect(read("src/components/celebrations/HypeBar.tsx")).not.toContain("compactMoney(data.mine.ap)");
  });
});

describe("check-in dialog", () => {
  const src = read("src/components/celebrations/MorningCheckin.tsx");
  it("asks unlicensed agents for study minutes, not AP", () => {
    expect(src).toContain("How many minutes will you study today?");
    expect(src).toContain("{licensed && (<>");
  });
  it("respects the Settings toggle for the automatic pop-up and opens from the Home card", () => {
    expect(src).toContain("!s.prompt");
    expect(src).toContain("OPEN_CHECKIN_EVENT");
  });
});

describe("huddle copy is one fact everywhere (weekdays, 10:00 AM Central, Slack, camera on)", () => {
  const surfaces = [
    "src/components/dashboard/JoinYourTeam.tsx",
    "src/pages/Welcome.tsx",
    "src/components/onboarding/AgentTrainingVideo.tsx",
    "supabase/functions/slack-unlicensed-welcome/text.ts",
    "supabase/functions/send-agent-onboarding-email/index.ts",
    "supabase/functions/send-licensing-instructions/index.ts",
    "supabase/functions/notify-agent-live-field/index.ts",
    "supabase/functions/notify-course-complete/index.ts",
    "supabase/functions/notify-training-reminder/index.ts",
  ];
  it.each(surfaces)("%s never says the huddle is Monday-only, on Discord, or in CST", (path) => {
    const src = read(path);
    expect(src).not.toMatch(/Every Monday at 10|Monday huddle|Meeting room|Discord voice rooms|10:00 AM CST|Full training starts Monday/);
  });
  it("the welcome page keeps Discord but puts the huddle in Slack", () => {
    const welcome = read("src/pages/Welcome.tsx");
    expect(welcome).toContain("Discord is where the team celebrates deals and hires");
    expect(welcome).toContain("Every weekday at 10:00 AM Central (11:00 AM Eastern), live in Slack #general");
  });
});
