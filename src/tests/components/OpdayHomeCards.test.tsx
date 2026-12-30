/**
 * Sam 2026-12-25: the unlicensed path card and the hideable quarter card on Home.
 * Part 2 of the unlicensed card (the $100 referral and covered licensing) must stay closed unless the
 * site flag is exactly "true"; a missing row or a failed read keeps it closed.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  flag: null as null | { value: string },
  flagError: false,
  hiddenCards: [] as string[],
  upserts: [] as Array<Record<string, unknown>>,
  quarter: { amount: 12345.6, deals: 3, start: "2026-10-01", end: "2027-01-01" } as unknown,
  rpcCalls: [] as Array<{ fn: string; args: unknown }>,
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: unknown) => {
      db.rpcCalls.push({ fn, args });
      return Promise.resolve({ data: db.quarter, error: null });
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve(table === "system_settings"
            ? (db.flagError ? { data: null, error: { message: "denied" } } : { data: db.flag, error: null })
            : { data: { hidden_cards: db.hiddenCards }, error: null }),
        }),
      }),
      upsert: (row: Record<string, unknown>) => { db.upserts.push(row); return Promise.resolve({ error: null }); },
    }),
  },
}));

import { QuarterProductionCard, QUARTER_CARD_KEY, quarterWords } from "@/components/dashboard/QuarterProductionCard";
import { UNLICENSED_CALL_RULE, UnlicensedPathCard } from "@/components/dashboard/UnlicensedPathCard";

const mount = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

beforeEach(() => {
  db.flag = null; db.flagError = false; db.hiddenCards = []; db.upserts = []; db.rpcCalls = [];
  db.quarter = { amount: 12345.6, deals: 3, start: "2026-10-01", end: "2027-01-01" };
});

describe("UnlicensedPathCard", () => {
  it("always says: start today, no insurance commission until licensed, and the call rule", async () => {
    mount(<UnlicensedPathCard />);
    expect(screen.getByText("You can start today.")).toBeInTheDocument();
    expect(screen.getByText(/we can't pay you insurance commission until you are licensed/)).toBeInTheDocument();
    expect(screen.getByText(UNLICENSED_CALL_RULE)).toBeInTheDocument();
    expect(UNLICENSED_CALL_RULE).toBe("Book the call and hand it to a licensed agent. No products, prices or carriers until you're licensed.");
  });

  it.each([
    ["no flag row", null, false],
    ["flag false", { value: "false" }, false],
    ["flag read fails", { value: "true" }, true],
  ])("keeps the $100 referral and covered licensing closed: %s", async (_name, flag, fails) => {
    db.flag = flag; db.flagError = fails;
    mount(<UnlicensedPathCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("unlicensed-offer")).toBeNull();
    expect(screen.queryByText(/\$100/)).toBeNull();
  });

  it("shows the $100 referral and the covered licensing only when the flag is exactly true", async () => {
    db.flag = { value: "true" };
    mount(<UnlicensedPathCard />);
    const offer = await screen.findByTestId("unlicensed-offer");
    expect(offer.textContent).toContain("$100 referral");
    expect(offer.textContent).toContain("Do 3 of those and we cover your tests, fingerprints and everything else");
  });
});

describe("QuarterProductionCard", () => {
  it("names the quarter from the server's dates", () => {
    expect(quarterWords("2026-10-01", "2027-01-01")).toBe("Q4 2026 · Oct 1 to Dec 31");
    expect(quarterWords("2027-01-01", "2027-04-01")).toBe("Q1 2027 · Jan 1 to Mar 31");
  });

  it("shows the viewer's own quarter, asks the server with no arguments, and Hide saves the choice", async () => {
    mount(<QuarterProductionCard />);
    expect((await screen.findByTestId("quarter-amount")).textContent).toBe("$12,346");
    expect(screen.getByText(/Q4 2026 · Oct 1 to Dec 31 · 3 sales posted/)).toBeInTheDocument();
    expect(db.rpcCalls).toEqual([{ fn: "galaxy_my_quarter", args: undefined }]);

    fireEvent.click(screen.getByRole("button", { name: /Hide/ }));
    expect(await screen.findByText("Your quarter production is hidden.")).toBeInTheDocument();
    expect(screen.queryByTestId("quarter-amount")).toBeNull();
    await waitFor(() => expect(db.upserts).toEqual([{ user_id: "user-1", hidden_cards: [QUARTER_CARD_KEY] }]));
  });

  it("comes back hidden when the saved choice is hidden, and Show brings the number back and saves it", async () => {
    db.hiddenCards = [QUARTER_CARD_KEY];
    mount(<QuarterProductionCard />);
    expect(await screen.findByText("Your quarter production is hidden.")).toBeInTheDocument();
    expect(screen.queryByTestId("quarter-amount")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show/ }));
    expect(await screen.findByTestId("quarter-amount")).toBeInTheDocument();
    await waitFor(() => expect(db.upserts).toEqual([{ user_id: "user-1", hidden_cards: [] }]));
  });
});
