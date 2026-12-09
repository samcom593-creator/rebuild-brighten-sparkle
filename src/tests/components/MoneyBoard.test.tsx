/**
 * Money board wording and the pace panel (Sam, 2026-12-09): "I'm on a 9-month advance ... these agents, they're
 * all on 6 months advance. Don't tell them they're on 6 month advance", and "add in how much money I'm on pace
 * for ... its own graph". The advance length reaches the page only for the owner; every other reader gets
 * amounts and no formula that names it.
 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MoneyBoardView } from "@/components/finances/MoneyBoard";
import { parseMoneyBoard, type MoneyBoardData } from "@/lib/moneyBoard";

const board = (agent: Record<string, unknown>, rows: unknown[][], recent: unknown[] = [], extra: Record<string, unknown> = {}): MoneyBoardData => parseMoneyBoard({
  ok: true, as_of: "2026-12-08", first_day: "2026-11-03", viewing_other: false, ...extra,
  agent: {
    id: "a", name: "Pat Lee", pct: 80, pct_used: 80, provenance: "admin_ui", ethos_level: "Level 16", sheet_level: null,
    licensed: true, ethos_contract: true, referral_lane: false, downline: 2, ...agent,
  },
  rows, people: { a: "Pat Lee", r1: "Riley Ray", s2: "Sky Sol" }, recent,
}) as MoneyBoardData;

// An agent on 80%: a $1,200 policy shows $480 when it posts, and a later month of an older deal shows $80.
const AGENT_ROWS = [
  ["2026-11-10", "direct", "a", null, 1, 1200, 80, 480],
  ["2026-12-01", "direct", "a", null, 1, 1200, 80, 480],
  ["2026-12-02", "override", "s2", "r1", 1, 2000, 20, 200],
  ["2026-12-03", "direct_trail", "a", null, 1, 1200, 80, 80],
];
const AGENT_RECENT = [{ d: "2026-12-01", kind: "direct", seller: "a", via: null, client: "Jordan Miles", carrier: "Ethos", ap: 1200, rate: 80, amount: 480, state: "pending" }];
// The owner on 125% with 9 months up front: $1,200 × 125% × 9/12 = $1,125; a report on 80% leaves a 45% spread.
const OWNER_ROWS = [
  ["2026-11-12", "override", "s2", "r1", 1, 2000, 45, 675],
  ["2026-12-01", "direct", "a", null, 1, 1200, 125, 1125],
  ["2026-12-02", "override", "s2", "r1", 2, 4000, 45, 1350],
  ["2026-12-03", "override_trail", "s2", "r1", 1, 2000, 45, 50],
];
const OWNER_RECENT = [{ d: "2026-12-01", kind: "direct", seller: "a", via: null, client: "Jordan Miles", carrier: "Ethos", ap: 1200, rate: 125, amount: 1125, state: "paid" }];

const mount = (data: MoneyBoardData) => render(<MemoryRouter><MoneyBoardView data={data} /></MemoryRouter>);
const page = () => document.body.textContent ?? "";
/** Anything that would tell a reader the advance or its length. (A bare "11/12" is a date on the day chart.) */
const ADVANCE = /advance|×\s*\d+\s*\/\s*12|of 12 months|\d+-month|months? \d+ to 12/i;

describe("money board for an agent", () => {
  it("never names the advance or its length, on any view", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT));
    expect(page()).not.toMatch(ADVANCE);
    for (const view of ["Per hour", "Day", "Year", "Month"]) {
      fireEvent.click(screen.getByRole("button", { name: view }));
      expect(page()).not.toMatch(ADVANCE);
    }
    fireEvent.click(screen.getByRole("button", { name: "After chargebacks" }));
    expect(page()).not.toMatch(ADVANCE);
  });

  it("says how a deal pays without a formula, and marks later-month money as from earlier deals", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT));
    const how = within(screen.getByRole("region", { name: "How you get paid" }));
    expect(how.getByText(/Each deal pays you when it posts, then month by month while the policy stays in force/)).toBeInTheDocument();
    expect(how.queryByText(/Annual premium ×/)).not.toBeInTheDocument();
    // December: one deal, $480 when it posted, plus $80 from an earlier deal. The later month is not a second deal.
    expect(screen.getByText("1 deal · $1,200 premium · $80 from earlier deals")).toBeInTheDocument();
    const latest = within(screen.getByRole("region", { name: "Latest money" }));
    expect(latest.getByText("12/1 · Ethos · $1,200 premium")).toBeInTheDocument();
    expect(latest.getByText("+$480")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Overrides" })).getByText("$2,000 premium · 1 deal · you keep 20%")).toBeInTheDocument();
  });

  it("keeps the referral lane free of it too", () => {
    mount(board({ licensed: false, ethos_contract: false, referral_lane: true, downline: 0 }, [
      ["2026-12-01", "referral_pending", "a", null, 1, 1200, 100, 100],
      ["2026-12-01", "would_pay", "a", null, 1, 1200, 70, 420],
    ], AGENT_RECENT));
    expect(page()).not.toMatch(ADVANCE);
    expect(screen.getByText(/up front to a licensed agent with an Ethos contract/)).toBeInTheDocument();
    expect(screen.getByText("What a licensed agent with an Ethos contract is paid as the same deals post")).toBeInTheDocument();
  });
});

describe("money board for the owner", () => {
  it("spells out the advance, the Ethos rate and the spread behind every figure", () => {
    mount(board({ pct: 125, pct_used: 125, ethos_level: "Level 25", advance_months: 9 }, OWNER_ROWS, OWNER_RECENT));
    const how = within(screen.getByRole("region", { name: "How you get paid" }));
    expect(how.getByText("9 of 12 months")).toBeInTheDocument();
    expect(how.getByText(/owner view, agents are never shown this/)).toBeInTheDocument();
    expect(how.getByText(/Annual premium × 125% × 9\/12 when the deal posts\. A \$1,200 policy pays you/)).toBeInTheDocument();
    expect(how.getByText("$1,125")).toBeInTheDocument();
    expect(how.getByText(/Team premium × \(your 125% minus your direct report's Ethos rate\) × 9\/12 up front/)).toBeInTheDocument();
    expect(how.getByText(/Months 10 to 12 land one at a time, only on policies a carrier record or the deal shows in force/)).toBeInTheDocument();
    const overrides = within(screen.getByRole("region", { name: "Overrides" }));
    expect(overrides.getByText("$4,000 premium · 2 deals · 125% − 80% = 45% × 9/12 · +$50 later months")).toBeInTheDocument();
    expect(overrides.getAllByText("$1,400")).toHaveLength(2); // the panel total and Riley's line: $1,350 up front + $50 later
    // The top board is built to be screenshotted and posted: it carries no advance, even on the owner's own screen.
    expect(screen.getByText("1 deal · $1,200 premium")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Your money" }).textContent ?? "").not.toMatch(ADVANCE);
    expect(within(screen.getByRole("region", { name: "Latest money" })).getByText("12/1 · Ethos · $1,200 premium × 125% × 9/12")).toBeInTheDocument();
  });

  it("reads a direct report with only later-month money as earlier deals, not as $0 of premium", () => {
    mount(board({ pct: 125, pct_used: 125, advance_months: 9 }, [["2026-12-03", "override_trail", "s2", "r1", 1, 2000, 45, 50]], []));
    const overrides = within(screen.getByRole("region", { name: "Overrides" }));
    expect(overrides.getByText("Earlier deals still in force · 125% − 80% = 45%")).toBeInTheDocument();
    expect(overrides.queryByText(/\$0 premium/)).not.toBeInTheDocument();
  });

  it("shows an agent's own terms when the owner opens that agent", () => {
    mount({ ...board({ advance_months: 6 }, AGENT_ROWS, AGENT_RECENT), viewingOther: true });
    const how = within(screen.getByRole("region", { name: "How you get paid" }));
    expect(how.getByText("6 of 12 months")).toBeInTheDocument();
    expect(how.getByText(/Annual premium × 80% × 6\/12 when the deal posts/)).toBeInTheDocument();
    expect(how.getByText("$480")).toBeInTheDocument();
    expect(how.getByText(/Months 7 to 12 land one at a time/)).toBeInTheDocument();
  });
});

// 233 older policies with no carrier status; 86 of the 278 older policies that do have one are in force.
const UNBACKED = { unbacked: { policies: 233, month: 4374.45, year: 34877.3, seen_in_force: 86, seen_known: 278 } };

describe("later months with no carrier record", () => {
  it("tells the owner what is not counted, the most it could be, and what the known policies suggest", () => {
    mount(board({ pct: 125, pct_used: 125, advance_months: 9 }, OWNER_ROWS, OWNER_RECENT, UNBACKED));
    const note = within(screen.getByRole("region", { name: "How you get paid" })).getByTestId("money-unbacked");
    expect(note).toHaveTextContent("Later months on 233 older policies with no carrier status on file.");
    expect(note).toHaveTextContent("If every one is still in force that is $4,374 more this month and $34,877 this year.");
    expect(note).toHaveTextContent("Of older policies that do have a status, 31% are still in force, which makes it closer to $1,353 and $10,789.");
  });

  it("gives no likely figure when too few older policies have a status to judge by", () => {
    mount(board({ pct: 125, pct_used: 125, advance_months: 9 }, OWNER_ROWS, OWNER_RECENT,
      { unbacked: { policies: 4, month: 120, year: 300, seen_in_force: 3, seen_known: 6 } }));
    const note = screen.getByTestId("money-unbacked");
    expect(note).toHaveTextContent("Later months on 4 older policies");
    expect(note).not.toHaveTextContent("still in force, which makes it closer");
  });

  it("is never added to the money shown as earned", () => {
    const withNote = board({ pct: 125, pct_used: 125, advance_months: 9 }, OWNER_ROWS, OWNER_RECENT, UNBACKED);
    const without = board({ pct: 125, pct_used: 125, advance_months: 9 }, OWNER_ROWS, OWNER_RECENT);
    expect(withNote.rows).toEqual(without.rows);
    mount(withNote);
    // December for the owner: $1,125 own deal + $1,350 override + $50 later month, with or without the note.
    expect(screen.getAllByText("$2,525").length).toBeGreaterThan(0);
  });

  it("stays off an agent's page even if a payload carried it", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT, UNBACKED));
    expect(screen.queryByTestId("money-unbacked")).not.toBeInTheDocument();
    expect(page()).not.toMatch(/no carrier status/i);
    expect(page()).not.toMatch(ADVANCE);
  });
});

describe("on pace for", () => {
  it("has its own panel and graph: what is in, where the month finishes, and last month beside it", () => {
    mount(board({ pct: 125, pct_used: 125, advance_months: 9 }, OWNER_ROWS, OWNER_RECENT));
    const pace = within(screen.getByRole("region", { name: "On pace for" }));
    // December so far $2,525. The last 30 days hold $3,200 over 22 work days ($145.45 a day); 17 work days are left.
    expect(pace.getByText("$4,998")).toBeInTheDocument();
    expect(pace.getByText("in December 2026")).toBeInTheDocument();
    expect(pace.getByRole("img", { name: "December 2026 running total: $2,525 in so far, on pace for $4,998. November 2026 finished at $675." })).toBeInTheDocument();
    expect(pace.getByText("On pace $4,998 by Dec 31")).toBeInTheDocument();
    expect(pace.getByText("Nov by day 8 $0")).toBeInTheDocument();
    expect(pace.getByText("+$4,323 vs November 2026")).toBeInTheDocument();
    for (const fact of ["This year", "Next 12 months", "November 2026", "Per work day"]) expect(pace.getByText(fact)).toBeInTheDocument();
    expect(pace.getAllByText("$145")).toHaveLength(2); // in the sentence and as its own fact
    expect(pace.getByText("$37,964")).toBeInTheDocument(); // 261 work days in the next twelve months
  });

  it("follows the Earned / After chargebacks switch and reads out any day", () => {
    mount(board({}, [...AGENT_ROWS, ["2026-12-04", "cb_direct", "a", null, 1, 1200, 80, 240]], AGENT_RECENT));
    const pace = within(screen.getByRole("region", { name: "On pace for" }));
    expect(pace.getByText("in December 2026")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "After chargebacks" }));
    expect(pace.getByText("in December 2026, after chargebacks")).toBeInTheDocument();
    expect(pace.getByText(/Chargebacks -\$/)).toBeInTheDocument();
    const days = pace.getByRole("img").querySelectorAll(".money-pace__hits span");
    expect(days).toHaveLength(31);
    fireEvent.pointerEnter(days[30]);
    expect(pace.getByText("Thu, Dec 31")).toBeInTheDocument();
    expect(pace.getByText(/at this pace/)).toBeInTheDocument();
    fireEvent.pointerEnter(days[1]);
    expect(pace.getByText("Wed, Dec 2")).toBeInTheDocument();
    expect(pace.getByText(/in by then/)).toBeInTheDocument();
  });

  it("stays off the page until there is money to pace", () => {
    mount(board({}, []));
    expect(screen.queryByRole("region", { name: "On pace for" })).not.toBeInTheDocument();
    expect(screen.getByText("Best month")).toBeInTheDocument();
  });
});
