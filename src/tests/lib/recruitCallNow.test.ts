import { describe, expect, it } from "vitest";
import type { WorklistRow } from "@/lib/recruitingQueues";
import {
  appliedAgo,
  breakStreak,
  buildCallQueue,
  bumpStreak,
  callNowCounts,
  canBeCalled,
  inCallWindow,
  isStreakMilestone,
  nextTryAt,
  planForTap,
  quickTimes,
  readStreak,
  tierOf,
  zoneFor,
} from "@/lib/recruitCallNow";

// Wednesday 2026-12-09, 11:00 AM Phoenix (18:00 UTC): 1 PM Eastern, 10 AM Pacific.
const NOW = new Date("2026-12-09T18:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function row(patch: Partial<WorklistRow> & { id: string }): WorklistRow {
  return {
    first_name: "Pat", last_name: "Lee", email: "pat@example.com", phone: "(602) 867-5309", state: "AZ",
    time_zone: null, time_zone_source: null, license_status: "unlicensed", license_progress: null, status: "new",
    next_step_stage_key: null, created_at: new Date(NOW.getTime() - 2 * DAY).toISOString(), assigned_agent_id: null,
    recruiting_owner_user_id: null, last_contacted_at: null, last_contact_outcome: null, last_contact_outcome_at: null,
    last_contact_channel: null, next_action: null, next_action_due_at: null, next_action_set_at: null, has_agent: false,
    waiting_reason: null, next_review_at: null, next_step_due_at: null, phone_bad_at: null, email_bad_at: null,
    sms_consent_given: true, email_consent_given: true, do_not_contact_at: null,
    ...patch,
  };
}

const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const ahead = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000).toISOString();

describe("who can be called", () => {
  it("leaves out closed people, bad numbers and numbers that cannot be dialled", () => {
    expect(canBeCalled(row({ id: "ok" }))).toBe(true);
    expect(canBeCalled(row({ id: "dnc", do_not_contact_at: ago(1) }))).toBe(false);
    expect(canBeCalled(row({ id: "bad", phone_bad_at: ago(1) }))).toBe(false);
    expect(canBeCalled(row({ id: "none", phone: "" }))).toBe(false);
    expect(canBeCalled(row({ id: "test-record", phone: "(555) 555-0101" }))).toBe(false);
    expect(canBeCalled(row({ id: "real-555", phone: "(480) 555-2368" }))).toBe(true);
    expect(canBeCalled(row({ id: "joined", has_agent: true }))).toBe(false);
    expect(canBeCalled(row({ id: "no", last_contact_outcome: "not_interested", last_contact_outcome_at: ago(1) }))).toBe(false);
  });

  it("puts a marked person back only when the next step is due", () => {
    const base = { last_contact_outcome: "no_answer", last_contact_outcome_at: ago(1), next_action: "Try again" };
    expect(tierOf(row({ id: "later", ...base, next_action_due_at: ahead(5) }), NOW.getTime())).toBeNull();
    expect(tierOf(row({ id: "due", ...base, next_action_due_at: ahead(-1) }), NOW.getTime())).toBe("followup_due");
    expect(tierOf(row({ id: "cb", ...base, last_contact_outcome: "callback", next_action_due_at: ahead(-1) }), NOW.getTime())).toBe("callback_due");
  });
});

describe("calling order", () => {
  const rows = [
    row({ id: "old-unlicensed", created_at: ago(120) }),
    row({ id: "fresh-unlicensed", created_at: ago(1) }),
    row({ id: "licensed-old", license_status: "licensed", created_at: ago(200) }),
    row({ id: "licensed-new", license_status: "licensed", created_at: ago(1) }),
    row({ id: "pending", license_status: "pending", created_at: ago(3) }),
    row({ id: "followup", last_contact_outcome: "no_answer", last_contact_outcome_at: ago(2), next_action: "Try again", next_action_due_at: ahead(-2) }),
    row({ id: "callback", last_contact_outcome: "callback", last_contact_outcome_at: ago(1), next_action: "Call back", next_action_due_at: ahead(-1) }),
    row({ id: "waiting", last_contact_outcome: "interested", last_contact_outcome_at: ago(1), next_action: "Check", next_action_due_at: ahead(20) }),
  ];

  it("is promised callbacks, licensed, pending, fresh, follow-ups, then older", () => {
    expect(buildCallQueue(rows, NOW).map((q) => q.row.id)).toEqual([
      "callback", "licensed-new", "licensed-old", "pending", "fresh-unlicensed", "followup", "old-unlicensed",
    ]);
  });

  it("moves a skipped person behind everyone and a pinned person to the front", () => {
    const skipped = buildCallQueue(rows, NOW, { skipped: new Set(["callback", "licensed-new"]) }).map((q) => q.row.id);
    expect(skipped.slice(0, 2)).toEqual(["licensed-old", "pending"]);
    expect(skipped.slice(-2)).toEqual(["callback", "licensed-new"]);
    expect(buildCallQueue(rows, NOW, { pinnedId: "old-unlicensed" })[0].row.id).toBe("old-unlicensed");
    // A pinned person who is closed is not forced onto the screen.
    expect(buildCallQueue([...rows, row({ id: "gone", has_agent: true })], NOW, { pinnedId: "gone" })[0].row.id).toBe("callback");
  });

  it("holds people outside calling hours until the rest are done", () => {
    // 5:00 AM Phoenix: 7 AM Eastern (too early), 4 AM Pacific (too early), 6 AM Central.
    const early = new Date("2026-12-09T12:00:00Z");
    const queue = buildCallQueue([
      row({ id: "ny-licensed", license_status: "licensed", state: "NY" }),
      row({ id: "unknown-zone", state: null }),
    ], early);
    expect(queue.map((q) => q.row.id)).toEqual(["unknown-zone", "ny-licensed"]);
    expect(queue[1].inWindow).toBe(false);
  });
});

describe("their clock", () => {
  it("reads the stored zone first, then the state, by code or by name", () => {
    expect(zoneFor({ time_zone: "America/Denver", state: "NY" })).toBe("America/Denver");
    expect(zoneFor({ time_zone: null, state: "tx" })).toBe("America/Chicago");
    expect(zoneFor({ time_zone: null, state: "North Carolina" })).toBe("America/New_York");
    expect(zoneFor({ time_zone: null, state: "Narnia" })).toBeNull();
  });

  it("allows 8 AM to 9 PM local and never blocks an unknown zone", () => {
    expect(inCallWindow({ time_zone: null, state: "NY" }, NOW)).toBe(true);
    expect(inCallWindow({ time_zone: null, state: "NY" }, new Date("2026-12-10T02:30:00Z"))).toBe(false); // 9:30 PM Eastern
    expect(inCallWindow({ time_zone: null, state: "CA" }, new Date("2026-12-09T15:30:00Z"))).toBe(false); // 7:30 AM Pacific
    expect(inCallWindow({ time_zone: null, state: null }, new Date("2026-12-09T09:00:00Z"))).toBe(true);
  });
});

describe("scoreboard", () => {
  it("counts who is still unmarked and what was marked today", () => {
    const counts = callNowCounts([
      row({ id: "a" }),
      row({ id: "b", license_status: "licensed" }),
      row({ id: "c", phone: "" }),
      row({ id: "joined", has_agent: true }),
      row({ id: "today-booked", last_contact_outcome: "appointment_booked", last_contact_outcome_at: ahead(-1), next_action_due_at: ahead(24) }),
      row({ id: "today-miss", last_contact_outcome: "no_answer", last_contact_outcome_at: ahead(-2), next_action_due_at: ahead(24) }),
      row({ id: "yesterday", last_contact_outcome: "interested", last_contact_outcome_at: ago(1), next_action_due_at: ahead(24) }),
    ], NOW);
    expect(counts).toEqual({ unmarked: 3, unmarkedLicensed: 1, unmarkedNoPhone: 1, markedToday: 2, reachedToday: 1, bookedToday: 1 });
  });
});

describe("what a tap records", () => {
  const person = row({ id: "p" });

  it("gives every tap that keeps the person open a dated next step", () => {
    for (const tap of ["interested", "no_answer", "voicemail", "wrong_number"] as const) {
      const plan = planForTap(tap, person, NOW);
      expect(plan?.nextAction, tap).toBeTruthy();
      expect(new Date(plan?.nextActionDueAt ?? 0).getTime(), tap).toBeGreaterThan(NOW.getTime());
    }
  });

  it("closes on not interested and do not contact", () => {
    expect(planForTap("not_interested", person, NOW)).toMatchObject({ outcome: "not_interested", nextAction: null, nextActionDueAt: null });
    expect(planForTap("do_not_contact", person, NOW)).toMatchObject({ outcome: "do_not_contact", nextAction: null });
  });

  it("will not guess the time of a callback or a booked call", () => {
    expect(planForTap("callback", person, NOW)).toBeNull();
    expect(planForTap("booked", person, NOW)).toBeNull();
    const when = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
    expect(planForTap("callback", person, NOW, when)).toMatchObject({ outcome: "callback", nextAction: "Call back", nextActionDueAt: when.toISOString() });
    expect(planForTap("booked", person, NOW, when)).toMatchObject({ outcome: "appointment_booked", nextAction: "Interview" });
  });

  it("records a voicemail as a no answer with a note, and names the licensed next step", () => {
    expect(planForTap("voicemail", person, NOW)).toMatchObject({ outcome: "no_answer", notes: "Left a voicemail", channel: "call" });
    expect(planForTap("interested", row({ id: "l", license_status: "licensed" }), NOW)?.nextAction).toBe("Check they started contracting");
    expect(planForTap("interested", person, NOW)?.nextAction).toBe("Check they started licensing");
  });

  it("retries a first miss sooner than a second miss in a row", () => {
    const first = nextTryAt({ last_contact_outcome: null }, NOW).getTime();
    const second = nextTryAt({ last_contact_outcome: "no_answer" }, NOW).getTime();
    expect(first).toBeGreaterThan(NOW.getTime());
    expect(first - NOW.getTime()).toBeLessThanOrEqual(DAY);
    expect(second - NOW.getTime()).toBeGreaterThan(DAY);
  });

  it("only offers times that are still ahead", () => {
    for (const pick of quickTimes(NOW)) expect(pick.at.getTime()).toBeGreaterThan(NOW.getTime());
    expect(quickTimes(NOW).map((p) => p.label)).toContain("Tomorrow 10 AM");
  });
});

describe("streak", () => {
  it("counts up, keeps the best, resets on a skip and on a new day", () => {
    let s = readStreak(null, NOW);
    s = bumpStreak(bumpStreak(s, NOW), NOW);
    expect(s).toMatchObject({ streak: 2, best: 2 });
    s = breakStreak(s, NOW);
    expect(s).toMatchObject({ streak: 0, best: 2 });
    expect(readStreak(JSON.stringify(s), new Date(NOW.getTime() + DAY))).toMatchObject({ streak: 0, best: 0 });
    expect(readStreak("{not json", NOW)).toMatchObject({ streak: 0, best: 0 });
    expect(isStreakMilestone(5)).toBe(true);
    expect(isStreakMilestone(4)).toBe(false);
    expect(isStreakMilestone(0)).toBe(false);
  });
});

describe("applied ago", () => {
  it("speaks in minutes, hours, days and months", () => {
    expect(appliedAgo(new Date(NOW.getTime() - 60_000).toISOString(), NOW)).toBe("just now");
    expect(appliedAgo(new Date(NOW.getTime() - 5 * 60 * 60 * 1000).toISOString(), NOW)).toBe("5 hours ago");
    expect(appliedAgo(ago(3), NOW)).toBe("3 days ago");
    expect(appliedAgo(ago(120), NOW)).toBe("4 months ago");
    expect(appliedAgo(null, NOW)).toBe("date unknown");
  });
});

describe("speed to lead wording", () => {
  it("says how many were called, the median in working time, and who is still waiting", async () => {
    const { speedToLeadLine, workingMinutes } = await import("@/lib/recruitCallNow");
    expect(speedToLeadLine({ days: 7, applied: 15, called: 3, waiting: 12, within_15: 1, median_minutes: 9 }))
      .toBe("3 of 15 applicants called, median 9 working min. 12 still waiting on a first call.");
    expect(speedToLeadLine({ days: 7, applied: 4, called: 4, waiting: 0, within_15: 4, median_minutes: 125 }))
      .toBe("4 of 4 applicants called, median 2h 5m of working time. Nobody is waiting.");
    expect(workingMinutes(60)).toBe("1h of working time");
  });

  it("leaves the median out when nobody has been called, and says nothing when there is no answer", async () => {
    const { speedToLeadLine } = await import("@/lib/recruitCallNow");
    expect(speedToLeadLine({ days: 7, applied: 15, called: 0, waiting: 15, within_15: 0, median_minutes: null }))
      .toBe("0 of 15 applicants called. 15 still waiting on a first call.");
    expect(speedToLeadLine({ days: 7, applied: 0, called: 0, waiting: 0, within_15: 0, median_minutes: null })).toBe("No applicants in this window.");
    expect(speedToLeadLine(null)).toBeNull();
  });
});
