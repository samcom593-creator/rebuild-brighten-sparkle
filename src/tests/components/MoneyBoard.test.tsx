/**
 * Money board wording and the pace panel (Sam, 2026-12-09): "I'm on a 9-month advance ... these agents, they're
 * all on 6 months advance. Don't tell them they're on 6 month advance", and "add in how much money I'm on pace
 * for ... its own graph". The advance length reaches the page only for the owner; every other reader gets
 * amounts and no formula that names it.
 *
 * Later the same day: "give it an option to show what the full amount is, and then in smaller text put the
 * advance". Every big figure is the full first year (premium x rate); the small "Advance $X" under it is what is
 * paid up front plus later months. The word "advance" is fine everywhere now; its LENGTH still never reaches an
 * agent or the top board.
 */
import { describe, expect, it, vi } from "vitest";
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

const mount = (data: MoneyBoardData, full?: boolean) => render(<MemoryRouter><MoneyBoardView data={data} full={full} /></MemoryRouter>);
const page = () => document.body.textContent ?? "";
/** Anything that would tell a reader the advance length. (A bare "11/12" is a date on the day chart.) */
const ADVANCE = /×\s*\d+\s*\/\s*12|of 12 months|\d+-month|\d+-mo\b|months? \d+ to 12/i;

describe("money board for an agent", () => {
  it("never names the advance or its length, on any view", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT));
    expect(page()).not.toMatch(ADVANCE);
    for (const view of ["Per hour", "Day", "Year", "Month"]) {
      fireEvent.click(screen.getByRole("button", { name: view }));
      expect(page()).not.toMatch(ADVANCE);
    }
    // Agents have no "after chargebacks" view (Sam 2026-12-18), so there is no switch to press.
    expect(screen.queryByRole("button", { name: "After chargebacks" })).not.toBeInTheDocument();
  });

  it("headlines the full first year with the advance in small print under it", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT));
    // December: $1,200 x 80% = $960 own + $2,000 x 20% = $400 override = $1,360 for the year.
    // Paid up front: $480 + $200, plus $80 of a later month on an earlier deal = $760.
    expect(screen.getByTestId("money-hero-advance")).toHaveTextContent("Advance $760");
    expect(screen.getAllByText("$1,360").length).toBeGreaterThan(0);
    expect(screen.getByText("Advance $560")).toBeInTheDocument(); // direct tile: $480 + $80
    expect(screen.getByTestId("money-pace-advance")).toHaveTextContent(/^Advance \$/);
  });

  it("says how a deal pays without a formula, and marks later-month money as from earlier deals", () => {
    mount(board({}, AGENT_ROWS, AGENT_RECENT));
    const how = within(screen.getByRole("region", { name: "How you get paid" }));
    expect(how.getByText(/Each deal pays you an advance when it posts, then month by month while the policy stays in force/)).toBeInTheDocument();
    expect(how.queryByText(/Annual premium ×/)).not.toBeInTheDocument();
    // December: one deal. The later month of an earlier deal is in the advance, never a second deal.
    expect(screen.getByText("1 deal · $1,200 premium · advance includes $80 from earlier deals")).toBeInTheDocument();
    const latest = within(screen.getByRole("region", { name: "Latest money" }));
    expect(latest.getByText("12/1 · Ethos · $1,200 premium")).toBeInTheDocument();
    expect(latest.getByText("+$960")).toBeInTheDocument();
    expect(latest.getByText("Advance $480")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Overrides" })).getByText("$2,000 premium · 1 deal · your override")).toBeInTheDocument();
  });

  it("shows an agent gains only: no contract percent, no chargeback or loss tiles, no lost rows, no $0 (Sam 2026-12-18)", () => {
    const lost = { d: "2026-12-02", kind: "direct", seller: "a", via: null, client: "Casey Lost", carrier: "Ethos", ap: 900, rate: 80, amount: 360, state: "lost" };
    mount(board({}, [...AGENT_ROWS, ["2026-12-04", "cb_direct", "a", null, 1, 1200, 80, 240]], [...AGENT_RECENT, lost]));
    const text = page();
    expect(text).not.toMatch(/\d+% contract|you keep \d+%|your \d+%|at your \d+%/i);
    expect(text).toMatch(/Ethos Level 16/);
    expect(screen.queryByText("Chargebacks")).not.toBeInTheDocument();
    expect(screen.queryByText("Chargeback balance")).not.toBeInTheDocument();
    expect(text).not.toMatch(/Left on the table|Charged back|at risk|about to lapse|Policies shown lost/i);
    expect(screen.queryByText("Casey Lost")).not.toBeInTheDocument();
    expect(document.querySelector(".money-board--down, .money-chart--down, .money-tile--red, .money-panel__total--red")).toBeNull();
    expect(page()).not.toMatch(/\$0(?![\d,.])/);
  });

  it("gives an agent with policies to save one action, never the risk breakdown", () => {
    const onViewPolicies = vi.fn();
    render(<MemoryRouter><MoneyBoardView data={board({}, AGENT_ROWS, AGENT_RECENT)} onViewPolicies={onViewPolicies}
      extras={{ ok: true, chargebacks: { outstanding: 500, outstanding_count: 1, covered: 0, covered_count: 0 }, at_risk: { lapse_pending: 1, exposure: 900 }, deals: { pending: 2, at_risk: 1, active: 5, lapsed: 1, pending_ap: 2400 } }} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /Policies to save/ }));
    expect(onViewPolicies).toHaveBeenCalledTimes(1);
    expect(page()).not.toMatch(/Chargeback balance|outstanding|about to lapse|\d+ at risk/i);
  });

  it("shows a brand-new agent a dash, never $0", () => {
    mount(board({}, []));
    expect(page()).not.toMatch(/\$0(?![\d,.])/);
    expect(screen.getByText("Your first posted deal lands here with its first year and its advance.")).toBeInTheDocument();
  });

  it("keeps the referral lane free of it too", () => {
    mount(board({ licensed: false, ethos_contract: false, referral_lane: true, downline: 0 }, [
      ["2026-12-01", "referral_pending", "a", null, 1, 1200, 100, 100],
      ["2026-12-01", "would_pay", "a", null, 1, 1200, 70, 420],
    ], AGENT_RECENT));
    expect(page()).not.toMatch(ADVANCE);
    expect(screen.getByText(/in the first year to a licensed agent with an Ethos contract \(advance \$420\)/)).toBeInTheDocument();
    expect(screen.getByText("What a licensed agent with an Ethos contract makes in the first year on the same deals")).toBeInTheDocument();
    expect(screen.getAllByText("$840").length).toBeGreaterThan(0); // $1,200 x 70% for the year
  });
});

describe("money board for the owner", () => {
  it("spells out the advance, the Ethos rate and the spread behind every figure", () => {
    mount(board({ pct: 125, pct_used: 125, ethos_level: "Level 25", advance_months: 9 }, OWNER_ROWS, OWNER_RECENT));
    const how = within(screen.getByRole("region", { name: "How you get paid" }));
    expect(how.getByText("9 of 12 months")).toBeInTheDocument();
    expect(how.getByText(/owner view, agents are never shown this/)).toBeInTheDocument();
    expect(how.getByText(/Annual premium × 125% for the first year; × 9\/12 when the deal posts\. A \$1,200 policy is/)).toBeInTheDocument();
    expect(how.getByText("$1,500")).toBeInTheDocument();
    expect(how.getByText("$1,125")).toBeInTheDocument();
    expect(how.getByText(/Team premium × \(your 125% minus your direct report's Ethos rate\) × 9\/12 up front/)).toBeInTheDocument();
    expect(how.getByText(/Months 10 to 12 land one at a time, only on policies a carrier record or the deal shows in force/)).toBeInTheDocument();
    const overrides = within(screen.getByRole("region", { name: "Overrides" }));
    expect(overrides.getByText("$4,000 premium · 2 deals · 125% − 80% = 45% · advance has +$50 later months")).toBeInTheDocument();
    expect(overrides.getAllByText("$1,800")).toHaveLength(2); // the panel total and Riley's line: $4,000 x 45% for the year
    expect(overrides.getAllByText("9-mo advance $1,400")).toHaveLength(2); // $1,350 up front + $50 later
    // The top board is built to be screenshotted and posted: full year and "Advance $X", never the length.
    expect(screen.getByText("1 deal · $1,200 premium")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Your money" }).textContent ?? "").not.toMatch(ADVANCE);
    expect(screen.getByTestId("money-hero-advance")).toHaveTextContent("Advance $2,525");
    const latest = within(screen.getByRole("region", { name: "Latest money" }));
    expect(latest.getByText("12/1 · Ethos · $1,200 premium × 125%")).toBeInTheDocument();
    expect(latest.getByText("+$1,500")).toBeInTheDocument();
    expect(latest.getByText("9-mo advance $1,125")).toBeInTheDocument();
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
    expect(how.getByText(/Annual premium × 80% for the first year; × 6\/12 when the deal posts/)).toBeInTheDocument();
    expect(how.getByText("$960")).toBeInTheDocument();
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
    // December for the owner: $1,500 own deal + $1,800 override for the year; up front $1,125 + $1,350 + $50 later.
    expect(screen.getAllByText("$3,300").length).toBeGreaterThan(0);
    expect(screen.getByTestId("money-hero-advance")).toHaveTextContent("Advance $2,525");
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
    // Full year. December so far $3,300. The last 30 days hold $4,200 over 22 work days ($190.91 a day); 17 work days are left.
    expect(pace.getByText("$6,545")).toBeInTheDocument();
    expect(pace.getByText("in December 2026")).toBeInTheDocument();
    expect(pace.getByRole("img", { name: "December 2026 running total: $3,300 in so far, on pace for $6,545. November 2026 finished at $900." })).toBeInTheDocument();
    expect(pace.getByText("On pace $6,545 by Dec 31")).toBeInTheDocument();
    expect(pace.getByText("Nov by day 8 $0")).toBeInTheDocument();
    expect(pace.getByText("+$5,645 vs November 2026")).toBeInTheDocument();
    for (const fact of ["This year", "Next 12 months", "November 2026", "Per work day"]) expect(pace.getByText(fact)).toBeInTheDocument();
    expect(pace.getAllByText("$191")).toHaveLength(2); // in the sentence and as its own fact
    expect(pace.getByText("$49,827")).toBeInTheDocument(); // 261 work days in the next twelve months
    // The same pace on what is paid up front: $2,525 in, $3,200 over the last 30 days, 17 work days left.
    expect(pace.getByTestId("money-pace-advance")).toHaveTextContent("Advance $4,998");
  });

  it("follows the Earned / After chargebacks switch for a full reader and reads out any day", () => {
    mount(board({}, [...AGENT_ROWS, ["2026-12-04", "cb_direct", "a", null, 1, 1200, 80, 240]], AGENT_RECENT), true);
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
