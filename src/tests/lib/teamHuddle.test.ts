import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  huddleDaysLabel, huddleTimes, nextHuddleStart, parseTeamHuddle, TEAM_HUDDLE_DEFAULT, teamHuddleSentence, zoneName,
} from "@/lib/teamHuddle";

// MP-316: one fact for the team huddle, shown in the reader's own time zone.

const SUNDAY_NOON_UTC = new Date("2026-12-27T12:00:00Z"); // Sunday, no huddle
const MONDAY_EARLY_UTC = new Date("2026-12-28T12:00:00Z"); // Monday 6:00 AM Central
const MONDAY_LIVE_UTC = new Date("2026-12-28T16:10:00Z"); // Monday 10:10 AM Central, huddle on
const MONDAY_OVER_UTC = new Date("2026-12-28T16:45:00Z"); // Monday 10:45 AM Central, huddle over
const SUMMER_TUESDAY_UTC = new Date("2027-07-06T12:00:00Z"); // Central on daylight time

describe("the stored setting", () => {
  it("seeds exactly the built-in default, so the setting and the fallback can never say different things", () => {
    const sql = readFileSync("supabase/migrations/20261225083700_team_huddle_setting.sql", "utf8");
    const json = /'team_huddle',\s*'(\{.*\})'/.exec(sql)?.[1];
    expect(json).toBeTruthy();
    expect(parseTeamHuddle(json)).toEqual(TEAM_HUDDLE_DEFAULT);
    expect(sql).toContain("on conflict (key) do nothing");
    expect(sql).not.toMatch(/schema_migrations/);
  });

  it("states only what both owner sources agree on: Monday, 10:00 AM Central, in Slack, camera on", () => {
    expect(TEAM_HUDDLE_DEFAULT).toMatchObject({ days: [1], time: "10:00", timeZone: "America/Chicago", place: "Slack", joinUrl: null, bring: "Camera on." });
    const sql = readFileSync("supabase/migrations/20261225083700_team_huddle_setting.sql", "utf8");
    expect(sql).not.toMatch(/"days":\[1,/);
  });

  it("reads a changed value", () => {
    expect(parseTeamHuddle('{"days":[1],"time":"9:30","time_zone":"America/New_York","place":"Zoom","join_url":"https://example.com/j","bring":"Notes"}'))
      .toEqual({ days: [1], time: "09:30", timeZone: "America/New_York", minutes: 30, place: "Zoom", joinUrl: "https://example.com/j", bring: "Notes" });
  });

  it.each([
    ["not JSON", "Monday 10am"],
    ["no days", '{"days":[],"time":"10:00","time_zone":"America/Chicago","place":"Slack"}'],
    ["a day out of range", '{"days":[0],"time":"10:00","time_zone":"America/Chicago","place":"Slack"}'],
    ["a repeated day", '{"days":[1,1],"time":"10:00","time_zone":"America/Chicago","place":"Slack"}'],
    ["a bad time", '{"days":[1],"time":"25:00","time_zone":"America/Chicago","place":"Slack"}'],
    ["an unknown zone", '{"days":[1],"time":"10:00","time_zone":"Central","place":"Slack"}'],
    ["no place", '{"days":[1],"time":"10:00","time_zone":"America/Chicago","place":" "}'],
    ["a link that is not https", '{"days":[1],"time":"10:00","time_zone":"America/Chicago","place":"Slack","join_url":"javascript:alert(1)"}'],
    ["an array", "[1,2]"],
    ["nothing", null],
  ])("refuses %s, so the screen shows the default instead of a broken line", (_label, raw) => {
    expect(parseTeamHuddle(raw)).toBeNull();
  });
});

describe("the days, in words", () => {
  it.each([
    [[1, 2, 3, 4, 5, 6], "Monday to Saturday"],
    [[1, 2, 3, 4, 5], "Monday to Friday"],
    [[1, 2, 3, 4, 5, 6, 7], "every day"],
    [[1], "every Monday"],
    [[1, 3, 5], "every Monday, Wednesday and Friday"],
    [[2, 4], "every Tuesday and Thursday"],
  ])("%j reads %s", (days, label) => {
    expect(huddleDaysLabel(days)).toBe(label);
  });
});

describe("the time, in the reader's own zone", () => {
  it.each([
    ["America/Phoenix", "9:00 AM", "Arizona"],
    ["America/New_York", "11:00 AM", "Eastern"],
    ["America/Los_Angeles", "8:00 AM", "Pacific"],
    ["America/Denver", "9:00 AM", "Mountain"],
    ["America/Chicago", "10:00 AM", "Central"],
  ])("%s sees %s %s", (zone, clock, name) => {
    const t = huddleTimes(TEAM_HUDDLE_DEFAULT, MONDAY_EARLY_UTC, zone);
    expect(t.homeClock).toBe("10:00 AM");
    expect(t.homeZone).toBe("Central");
    expect(t.viewerClock).toBe(clock);
    expect(t.viewerZone).toBe(name);
    expect(t.sameClock).toBe(zone === "America/Chicago");
  });

  it("follows Central's daylight time: Arizona is two hours behind in July, one in December", () => {
    const july = huddleTimes(TEAM_HUDDLE_DEFAULT, SUMMER_TUESDAY_UTC, "America/Phoenix");
    expect(july.start.toISOString()).toBe("2027-07-12T15:00:00.000Z"); // the next Monday, 10:00 AM CDT
    expect(july.viewerClock).toBe("8:00 AM");
    expect(huddleTimes(TEAM_HUDDLE_DEFAULT, MONDAY_EARLY_UTC, "America/Phoenix").viewerClock).toBe("9:00 AM");
    expect(huddleTimes(TEAM_HUDDLE_DEFAULT, SUMMER_TUESDAY_UTC, "America/New_York").viewerClock).toBe("11:00 AM");
  });

  it("names the day when the huddle falls on a different date for the reader", () => {
    const t = huddleTimes(TEAM_HUDDLE_DEFAULT, MONDAY_EARLY_UTC, "Asia/Manila");
    expect(t.viewerClock).toBe("12:00 AM");
    expect(t.viewerDay).toBe("Tuesday");
    expect(teamHuddleSentence(TEAM_HUDDLE_DEFAULT, { now: MONDAY_EARLY_UTC, viewerTz: "Asia/Manila" }))
      .toContain("That is 12:00 AM Tuesday Philippine Standard Time for you.");
  });

  it("writes the whole line in plain words", () => {
    expect(teamHuddleSentence(TEAM_HUDDLE_DEFAULT, { now: MONDAY_EARLY_UTC, viewerTz: "America/Phoenix" }))
      .toBe("Team huddle every Monday at 10:00 AM Central. That is 9:00 AM Arizona time for you. In Slack. Camera on.");
    expect(teamHuddleSentence(TEAM_HUDDLE_DEFAULT, { now: MONDAY_EARLY_UTC, viewerTz: "America/New_York" }))
      .toBe("Team huddle every Monday at 10:00 AM Central. That is 11:00 AM Eastern time for you. In Slack. Camera on.");
    expect(teamHuddleSentence(TEAM_HUDDLE_DEFAULT, { now: MONDAY_EARLY_UTC, viewerTz: "America/Chicago" }))
      .toBe("Team huddle every Monday at 10:00 AM Central. That is your time too. In Slack. Camera on.");
  });

  it("uses a changed setting everywhere the line is built", () => {
    const moved = { ...TEAM_HUDDLE_DEFAULT, days: [1, 3], time: "09:30", place: "Zoom", bring: "" };
    expect(teamHuddleSentence(moved, { now: MONDAY_EARLY_UTC, viewerTz: "America/Phoenix" }))
      .toBe("Team huddle every Monday and Wednesday at 9:30 AM Central. That is 8:30 AM Arizona time for you. In Zoom.");
    const daily = { ...TEAM_HUDDLE_DEFAULT, days: [1, 2, 3, 4, 5, 6] };
    expect(teamHuddleSentence(daily, { now: MONDAY_EARLY_UTC, viewerTz: "America/Phoenix" }))
      .toBe("Team huddle Monday to Saturday at 10:00 AM Central. That is 9:00 AM Arizona time for you. In Slack. Camera on.");
  });

  it("an invalid reader zone falls back to the huddle's own zone", () => {
    expect(huddleTimes(TEAM_HUDDLE_DEFAULT, MONDAY_EARLY_UTC, "Not/AZone").sameClock).toBe(true);
  });

  it("knows Phoenix as Arizona, not Mountain", () => {
    expect(zoneName("America/Phoenix", MONDAY_EARLY_UTC)).toBe("Arizona");
  });
});

describe("which huddle the line is about", () => {
  it("on Sunday shows Monday's", () => {
    expect(nextHuddleStart(TEAM_HUDDLE_DEFAULT, SUNDAY_NOON_UTC).toISOString()).toBe("2026-12-28T16:00:00.000Z");
  });

  it("while it is on, shows the one that is on", () => {
    expect(nextHuddleStart(TEAM_HUDDLE_DEFAULT, MONDAY_LIVE_UTC).toISOString()).toBe("2026-12-28T16:00:00.000Z");
  });

  it("once it is over, shows next Monday's", () => {
    expect(nextHuddleStart(TEAM_HUDDLE_DEFAULT, MONDAY_OVER_UTC).toISOString()).toBe("2027-01-04T16:00:00.000Z");
  });

  it("with a changed setting, moves to the next day it runs and skips the days it does not", () => {
    const daily = { ...TEAM_HUDDLE_DEFAULT, days: [1, 2, 3, 4, 5, 6] };
    expect(nextHuddleStart(daily, MONDAY_OVER_UTC).toISOString()).toBe("2026-12-29T16:00:00.000Z");
    expect(nextHuddleStart(daily, new Date("2027-01-02T17:00:00Z")).toISOString()).toBe("2027-01-04T16:00:00.000Z");
  });
});

/**
 * The build check (MP-316 part 3): an agent-facing file may not state a meeting day, time or place in its own
 * words. It renders src/lib/teamHuddle.ts instead. A line that names a meeting AND a clock time, weekday, zone,
 * Discord or #general fails here. Owner-only screens and past recordings are listed with the reason.
 */
describe("no screen states the huddle in its own words", () => {
  const NOT_THE_HUDDLE: Record<string, string> = {
    "src/components/dashboard/MondayRollCall.tsx": "owner's call list for the Monday meeting, owner-only",
    "src/components/training/VideoLibraryTab.tsx": "title of a past recording (Agency meeting: December 9)",
    "src/pages/ContentQueue.tsx": "owner's content planning notes",
  };
  const MEETING = /\b(huddles?|meetings?|team calls?)\b/i;
  const FACT = /(\b\d{1,2}(:\d{2})?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])|\b(mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?)\b|\bdiscord\b|#general|\b(central|eastern|pacific|mountain)\b|\b(cst|cdt|ct)\b)/i;
  const withoutComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  it("every agent-facing mention renders from the one setting", () => {
    const files = execFileSync("git", ["ls-files", "src/**/*.ts", "src/**/*.tsx"], { encoding: "utf8" }).split("\n").filter(Boolean)
      .filter((f) => !/^src\/(tests|data|integrations)\//.test(f) && !/\.test\.tsx?$/.test(f) && f !== "src/lib/teamHuddle.ts" && !(f in NOT_THE_HUDDLE));
    const found: string[] = [];
    for (const file of files) {
      withoutComments(readFileSync(file, "utf8")).split("\n").forEach((line, i) => {
        // The rendered line itself is the module speaking, not the file.
        const own = line.replace(/teamHuddleSentence\([^)]*\)/g, "");
        if (MEETING.test(own) && FACT.test(own)) found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(found).toEqual([]);
  });

  it("catches the old wording, so the check can fail", () => {
    for (const line of [
      "Every Monday at 10:00 AM Central: team meeting, live as a huddle in Slack #general.",
      "Be in the Meeting room Monday",
      "Meetings and live dials run in the Discord voice rooms.",
      "Full training starts Monday at 10 a.m. Central. Stay on team calls as long as you like.",
    ]) {
      expect(MEETING.test(line) && FACT.test(line)).toBe(true);
    }
  });

  it("the screens that show the huddle read it from the module", () => {
    for (const file of ["src/components/dashboard/JoinYourTeam.tsx", "src/pages/Welcome.tsx", "src/components/onboarding/AgentTrainingVideo.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source).toContain("useTeamHuddle()");
      expect(source).toContain("teamHuddleSentence(huddle)");
    }
  });
});
