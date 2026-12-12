import { describe, expect, it } from "vitest";

import {
  buildTeamQueue,
  hiredAgo,
  lastCheckInAt,
  lastTouch,
  numberMarkedWrong,
  planForTeamTap,
  teamCounts,
  teamOpenerFor,
  teamTierOf,
  TEAM_TAPS,
  type AgentContact,
} from "@/lib/teamCallNow";
import { makeOnboardingAgent as agent } from "@/tests/fixtures/onboardingAgent";

// Synthetic people and numbers only.
const TODAY = "2026-12-09";
const PHONE = "+16028675309";
/** A check-in a person logged, as owner_onboarding_dashboard() returns it. */
const checkIn = (at: string, status = "Reached", note = "Reached.") => ({ channel: "Phone", kind: "Manual contact", status, at, note });
/** An automated message from the same feed. */
const autoEmail = (at: string) => ({ channel: "Email", kind: "welcome", status: "Sent", at, note: null });
const book = (ids: string[], patch: Record<string, AgentContact> = {}) =>
  new Map<string, AgentContact>(ids.map((id) => [id, patch[id] ?? { phone: PHONE, state: "AZ" }]));

describe("teamTierOf", () => {
  it("leaves out anyone selling and anyone not active", () => {
    expect(teamTierOf(agent("a", { deals_30d: 2, first_posted: "2026-11-20" }))).toBeNull();
    expect(teamTierOf(agent("b", { active: false }))).toBeNull();
  });

  it("says where a licensed agent is stuck", () => {
    expect(teamTierOf(agent("a"))).toBe("first_deal");
    expect(teamTierOf(agent("b", { first_posted: "2026-09-01", last_posted: "2026-10-01" }))).toBe("quiet");
    expect(teamTierOf(agent("c", { contracted: false, on_ethos: false, stage: "Licensed" }))).toBe("not_contracted");
    // On the carrier's roster counts as contracted even when our own flag has not caught up.
    expect(teamTierOf(agent("d", { contracted: false, on_ethos: true }))).toBe("first_deal");
  });

  it("splits the unlicensed by how far along the course is", () => {
    expect(teamTierOf(agent("a", { license: "unlicensed", license_step: "finished_course" }))).toBe("finishing_licence");
    expect(teamTierOf(agent("b", { license: "unlicensed", license_step: "course_purchased" }))).toBe("finishing_licence");
    expect(teamTierOf(agent("c", { license: "unlicensed", license_step: null }))).toBe("not_licensed");
  });
});

describe("buildTeamQueue", () => {
  const roster = [
    agent("unlic", { license: "unlicensed", contracted: false, on_ethos: false, stage: "Licensing" }),
    agent("course", { license: "unlicensed", license_step: "finished_course", contracted: false, on_ethos: false, stage: "Licensing" }),
    agent("nocontract", { contracted: false, on_ethos: false, stage: "Licensed" }),
    agent("quietold", { first_posted: "2026-06-01", last_posted: "2026-08-01" }),
    agent("quietnew", { first_posted: "2026-06-01", last_posted: "2026-10-20" }),
    agent("oldhire", { hire_day: "2026-10-01" }),
    agent("newhire", { hire_day: "2026-12-07" }),
    agent("selling", { deals_30d: 3, first_posted: "2026-11-01", last_posted: "2026-12-05" }),
  ];
  const ids = roster.map((a) => a.id);

  it("calls licensed and closest to a first deal first, newest hire first", () => {
    const order = buildTeamQueue(roster, book(ids), TODAY).map((q) => q.agent.id);
    expect(order).toEqual(["newhire", "oldhire", "quietnew", "quietold", "nocontract", "course", "unlic"]);
  });

  it("gives every card the next step from the onboarding rules", () => {
    const queue = buildTeamQueue(roster, book(ids), TODAY);
    expect(queue.every((q) => q.ask.length > 0)).toBe(true);
    expect(queue.find((q) => q.agent.id === "nocontract")?.ask).toBe("Confirm onboarding contact and send the MGN link");
  });

  it("leaves out people with no number, people checked in on today, and people done this session", () => {
    const contacts = book(ids, { oldhire: { phone: null, state: "AZ" }, quietold: { phone: "12", state: null } });
    const touched = roster.map((a) => (a.id === "newhire" ? { ...a, communications: [checkIn("2026-12-09T16:00:00Z")] } : a));
    const order = buildTeamQueue(touched, contacts, TODAY, { done: new Set(["course"]) }).map((q) => q.agent.id);
    expect(order).toEqual(["quietnew", "nocontract", "unlic"]);
  });

  it("keeps a check-in from yesterday in the queue", () => {
    const touched = roster.map((a) => (a.id === "newhire" ? { ...a, communications: [checkIn("2026-12-08T16:00:00Z")] } : a));
    expect(buildTeamQueue(touched, book(ids), TODAY)[0].agent.id).toBe("newhire");
  });

  it("does not count an automated email as a check-in: the agent still needs a call", () => {
    const emailed = roster.map((a) => (a.id === "newhire"
      ? { ...a, last_touch_at: "2026-12-09T15:00:00Z", communications: [autoEmail("2026-12-09T15:00:00Z")] }
      : a));
    expect(buildTeamQueue(emailed, book(ids), TODAY)[0].agent.id).toBe("newhire");
    expect(teamCounts(emailed, book(ids), TODAY).checkedToday).toBe(0);
    expect(lastTouch(emailed.find((a) => a.id === "newhire")!, TODAY)).toBe("Nobody has checked in");
  });

  it("stops serving a number marked wrong until a different number is on file", () => {
    const wrong = planForTeamTap("wrong_number", { ask: "x", tier: "first_deal", phone: PHONE });
    expect(wrong.note).toBe("Wrong number: 6028675309.");
    const marked = roster.map((a) => (a.id === "newhire"
      ? { ...a, communications: [checkIn("2026-12-08T16:00:00Z", wrong.outcome, wrong.note), checkIn("2026-12-01T16:00:00Z")] }
      : a));
    expect(buildTeamQueue(marked, book(ids), TODAY).map((q) => q.agent.id)).not.toContain("newhire");
    expect(teamCounts(marked, book(ids), TODAY).stuckNoPhone).toBe(1);
    const fixed = book(ids, { newhire: { phone: "+14805550199", state: "AZ" } });
    expect(buildTeamQueue(marked, fixed, TODAY)[0].agent.id).toBe("newhire");
    // A later call that got through clears it.
    const reached = marked.map((a) => (a.id === "newhire" ? { ...a, communications: [checkIn("2026-12-08T18:00:00Z"), ...a.communications] } : a));
    expect(numberMarkedWrong(reached.find((a) => a.id === "newhire")!, PHONE)).toBe(false);
  });

  it("moves a skipped agent behind everyone else", () => {
    const order = buildTeamQueue(roster, book(ids), TODAY, { skipped: new Set(["newhire"]) }).map((q) => q.agent.id);
    expect(order[0]).toBe("oldhire");
    expect(order.at(-1)).toBe("newhire");
  });
});

describe("teamCounts", () => {
  it("counts who is selling, who is stuck where, and who cannot be called", () => {
    const roster = [
      agent("sell1", { deals_30d: 1, first_posted: "2026-11-30" }),
      agent("sell2", { deals_30d: 4, first_posted: "2026-10-01", license: "unlicensed" }),
      agent("first"),
      agent("first2", { communications: [checkIn("2026-12-09T15:00:00Z")] }),
      agent("quiet", { first_posted: "2026-08-01", last_posted: "2026-09-01" }),
      agent("unlic", { license: "unlicensed", contracted: false, on_ethos: false }),
      agent("gone", { active: false }),
    ];
    const contacts = book(["first", "first2", "quiet"]);
    const counts = teamCounts(roster, contacts, TODAY, new Set(["quiet"]));
    expect(counts.selling).toBe(2);
    expect(counts.stuck).toBe(4);
    expect(counts.stuckLicensed).toBe(3);
    expect(counts.byTier).toEqual({ first_deal: 2, quiet: 1, not_contracted: 0, finishing_licence: 0, not_licensed: 1 });
    expect(counts.stuckNoPhone).toBe(1);
    expect(counts.checkedToday).toBe(2);
    expect(counts.licensedNoLogin).toBe(0);
    const noLogin = new Map(contacts).set("first", { phone: PHONE, state: "AZ", hasLogin: false }).set("unlic", { phone: PHONE, state: "AZ", hasLogin: false });
    // Licensed only: an unlicensed person with no login is not who this line is about.
    expect(teamCounts(roster, noLogin, TODAY).licensedNoLogin).toBe(1);
    expect(buildTeamQueue(roster, noLogin, TODAY).find((q) => q.agent.id === "first")?.hasLogin).toBe(false);
  });
});

describe("planForTeamTap", () => {
  const item = { ask: "Seat on My Leads and book the first field block", tier: "first_deal" as const, phone: PHONE };

  it("records every tap as a phone check-in the database accepts", () => {
    const allowed = ["Reached", "No reply", "Bad contact", "Declined"];
    for (const tap of TEAM_TAPS) {
      const plan = planForTeamTap(tap, item);
      expect(plan.channel).toBe("Phone");
      expect(allowed).toContain(plan.outcome);
      expect(plan.note.length).toBeGreaterThan(0);
      expect(plan.note.length).toBeLessThanOrEqual(500);
    }
    expect(planForTeamTap("moving", item)).toMatchObject({ outcome: "Reached" });
    expect(planForTeamTap("no_answer", item)).toMatchObject({ outcome: "No reply" });
    expect(planForTeamTap("wrong_number", item)).toMatchObject({ outcome: "Bad contact" });
    expect(planForTeamTap("out", item)).toMatchObject({ outcome: "Declined" });
  });

  it("says what the call was about and keeps what was typed", () => {
    expect(planForTeamTap("moving", item).note).toBe("Reached. On it: Seat on My Leads and book the first field block.");
    expect(planForTeamTap("stuck", item, "  No laptop until Friday ").note)
      .toBe("Reached. Stuck, needs help: Seat on My Leads and book the first field block. No laptop until Friday");
  });

  it("never sends a note longer than the database allows", () => {
    expect(planForTeamTap("stuck", item, "x".repeat(900)).note).toHaveLength(500);
  });
});

describe("the words on the card", () => {
  it("says how long ago they were hired", () => {
    expect(hiredAgo({ hire_day: "2026-12-09", record_day: "2026-11-01" }, TODAY)).toBe("Hired today");
    expect(hiredAgo({ hire_day: "2026-12-08", record_day: "2026-11-01" }, TODAY)).toBe("Hired yesterday");
    expect(hiredAgo({ hire_day: null, record_day: "2026-11-27" }, TODAY)).toBe("Hired 12 days ago");
    expect(hiredAgo({ hire_day: "2026-06-09", record_day: "2026-06-09" }, TODAY)).toBe("Hired 6 months ago");
  });

  it("says when a person last checked in", () => {
    expect(lastTouch({ communications: [] }, TODAY)).toBe("Nobody has checked in");
    const two = { communications: [checkIn("2026-11-20T18:00:00Z"), checkIn("2026-12-03T18:00:00Z"), autoEmail("2026-12-08T18:00:00Z")] };
    expect(lastCheckInAt(two)).toBe("2026-12-03T18:00:00Z");
    expect(lastTouch(two, TODAY)).toBe("Last check-in 6 days ago");
  });

  it("opens with their first name and the thing they are stuck on", () => {
    const opener = teamOpenerFor({ tier: "not_contracted", agent: agent("x", { name: "Jordan Sample" }) });
    expect(opener.startsWith("Jordan, it's Sam.")).toBe(true);
    expect(opener).toContain("contracting");
  });
});

describe("a team lead's rows", () => {
  it("fills what a team lead is not sent with neutral values, so no owner-only step is ever asked of them", async () => {
    const { toTeamAgent, teamTierOf } = await import("@/lib/teamCallNow");
    const { nextOnboardingAction } = await import("@/lib/ownerOnboarding");
    const sent = {
      id: "a1", name: "Riley Rookie", active: true, stage: "Contracted" as const, license: "licensed", license_step: null,
      has_states: true, contracted: true, contracted_at: "2026-12-01", on_ethos: true, deals_30d: 0, first_posted: null,
      last_posted: null, hire_day: "2026-12-01", record_day: "2026-12-01", field_day: null, intake_status: null,
      delivery_state: null, manager_name: "Morgan Manager", communications: [],
    };
    const full = toTeamAgent(sent);
    expect(full).toMatchObject({ comp: null, owner_comp: null, ap_30d: 0, mgn_comp: null, follow_up_note: null, mgn_conflict: false });
    expect(teamTierOf(full)).toBe("first_deal");
    expect(nextOnboardingAction(full, "2026-12-09").text).toBe("Seat on My Leads and book the first field block");
    expect(toTeamAgent({ id: "a2", name: "No List" }).communications).toEqual([]);
  });

  it("opens in the caller's own name and writes the login-link text", async () => {
    const { teamOpenerFor, loginLinkText, loginLinkRefusal, toTeamAgent } = await import("@/lib/teamCallNow");
    const a = toTeamAgent({ id: "a1", name: "Riley Rookie" });
    expect(teamOpenerFor({ tier: "first_deal", agent: a }, "Morgan")).toContain("Riley, it's Morgan.");
    expect(teamOpenerFor({ tier: "first_deal", agent: a })).toContain("Riley, it's Sam.");
    expect(loginLinkText("Riley Rookie", "Morgan", "https://example.test/claim?t=abc"))
      .toBe("Riley, it's Morgan. Here is your Galaxy login link. It takes 2 minutes: https://example.test/claim?t=abc");
    expect(loginLinkRefusal("already_linked")).toBe("They already have a login.");
    expect(loginLinkRefusal(undefined)).toBe("This record cannot get a login link.");
  });
});
