import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseKeepCard, safeKeepUrl } from "@/lib/keepCard";

// MP-316 part 1. Behavior of the server function is proven in scripts/keep-tests/keep-card.mjs (PGlite);
// this file pins the client's reading of it and the contract lines a later edit must not lose.
const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261228190000_keep_card.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

const base = {
  show: true, mode: "card", first_name: "Dana", licensed: false, state: "WI",
  next: { key: "course", kind: "link", line: "Start your pre-licensing course.", button: "Open the course", url: "https://course.example.com/wi" },
  steps: [{ key: "slack", label: "Join the team Slack", done: true }, { key: "course", label: "Start your course", done: false, optional: false }],
  huddle: "{\"days\":[1],\"time\":\"10:00\",\"time_zone\":\"America/Chicago\",\"place\":\"Slack\"}",
  slack_url: "https://join.slack.com/t/x", in_slack: true, person: { first_name: "Milo" },
  request: { id: "r1", subject: "Stuck on: course", open: true, sent_on: "Dec 28", answered_on: null, answer: null },
};

describe("keep card parser", () => {
  it("shows nothing when the server says no card", () => {
    expect(parseKeepCard({ show: false, reason: "off" })).toBeNull();
    expect(parseKeepCard(null)).toBeNull();
    expect(parseKeepCard("show")).toBeNull();
  });

  it("reads a full card", () => {
    const card = parseKeepCard(base);
    expect(card?.next?.url).toBe("https://course.example.com/wi");
    expect(card?.steps).toHaveLength(2);
    expect(card?.personFirstName).toBe("Milo");
    expect(card?.request?.open).toBe(true);
  });

  it("hides the whole card on a malformed step or next step instead of showing half of it", () => {
    expect(parseKeepCard({ ...base, steps: [{ key: "slack", label: "Join", done: "yes" }] })).toBeNull();
    expect(parseKeepCard({ ...base, steps: [] })).toBeNull();
    expect(parseKeepCard({ ...base, next: { key: "x", kind: "surprise", line: "Do it." } })).toBeNull();
  });

  it("never turns anything but an in-app path or an https link into a button", () => {
    expect(safeKeepUrl("/dashboard/dialer")).toBe("/dashboard/dialer");
    expect(safeKeepUrl("https://exam.example.com")).toBe("https://exam.example.com");
    expect(safeKeepUrl("//evil.example.com")).toBeNull();
    expect(safeKeepUrl("javascript:alert(1)")).toBeNull();
    expect(safeKeepUrl("http://plain.example.com")).toBeNull();
    expect(safeKeepUrl("https://user:pw@example.com")).toBeNull();
  });
});

describe("keep card migration contract", () => {
  it("ships switched off", () => {
    expect(code).toContain("values ('keep_card_enabled', 'false')");
  });

  it("never calls the seat evaluation, dialer billing or starter-pack functions", () => {
    for (const banned of ["dialer_seat_eval", "galaxy_my_dialer_billing", "fn_starter_pack_candidates"]) expect(code).not.toContain(banned);
  });

  it("sends nothing and never sets license progress", () => {
    for (const banned of ["insert into public.notifications", "owner_sms_outbox", "license_milestone_outbox", "hire_lane_email_outbox", "set_agent_license_progress", "license_status ="]) {
      expect(code).not.toContain(banned);
    }
  });

  it("is self only: no agent id parameter, and anon cannot run either function", () => {
    expect(code).toContain("create or replace function public.keep_card()\n");
    expect(code).toContain("revoke all on function public.keep_card() from public, anon;");
    expect(code).toContain("revoke all on function public.keep_pick_state(text) from public, anon;");
  });
});
