/**
 * The result count over My Leads (2026-12-25): what "has a result" means, which leads are left out and why, the
 * sentence the strip shows, and when the clear is allowed to celebrate.
 */
import { describe, expect, it } from "vitest";
import {
  CLEAR_WATCH_START, contactHoldLabel, hasLeadResult, leadResultLabel, leadResultProgress, observeListClear,
  type LeadResultRow,
} from "@/lib/leadResultProgress";

const row = (status: string | null | undefined, attrs: Record<string, unknown> | null = null): LeadResultRow => ({ status, attrs });

describe("leadResultProgress", () => {
  it("counts nothing for an empty list and never calls it complete", () => {
    expect(leadResultProgress([])).toEqual({ withResult: 0, total: 0, held: 0, complete: false });
    expect(leadResultLabel(leadResultProgress([]))).toBe("");
  });

  it("calls a list with no saved outcome 0 of N", () => {
    const p = leadResultProgress([row("new"), row("new"), row("new")]);
    expect(p).toEqual({ withResult: 0, total: 3, held: 0, complete: false });
    expect(leadResultLabel(p)).toBe("0 of 3 leads have a result");
  });

  it("counts every one of the seven outcomes as a result, open ones included", () => {
    const statuses = ["no_answer", "callback", "appointment", "sold", "not_interested", "bad_number", "do_not_call"];
    const p = leadResultProgress(statuses.map((s) => row(s)));
    expect(p).toEqual({ withResult: 7, total: 7, held: 0, complete: true });
    expect(leadResultLabel(p)).toBe("All 7 leads have a result");
  });

  it("names a part-worked list with the count first and the verb agreeing", () => {
    expect(leadResultLabel(leadResultProgress([row("sold"), row("new"), row("no_answer"), row("new")]))).toBe("2 of 4 leads have a result");
    expect(leadResultLabel(leadResultProgress([row("sold"), row("new")]))).toBe("1 of 2 leads has a result");
    expect(leadResultLabel(leadResultProgress([row("new")]))).toBe("0 of 1 lead has a result");
    expect(leadResultLabel(leadResultProgress([row("callback")]))).toBe("Your 1 lead has a result");
  });

  it("treats missing, empty and unknown statuses as no result, and skips rows that are not rows", () => {
    const rows = [row(undefined), row(null), row(""), row("archived"), { attrs: { pool: "marketing" } }, null, undefined, row("sold")];
    expect(leadResultProgress(rows)).toEqual({ withResult: 1, total: 6, held: 0, complete: false });
  });

  it("reads a lead with no attrs at all as not held", () => {
    expect(leadResultProgress([{ status: "new" }, row("new", null)])).toEqual({ withResult: 0, total: 2, held: 0, complete: false });
  });

  it("leaves held leads with no result out of the total and says how many", () => {
    const p = leadResultProgress([
      row("new", { true_dnc: true }), row("new", { invalid_number: true }), row("new", { blocked: true }),
      row("new"), row("sold"),
    ]);
    expect(p).toEqual({ withResult: 1, total: 2, held: 3, complete: false });
    expect(leadResultLabel(p)).toBe("1 of 2 leads has a result · 3 held");
  });

  it("still counts a held lead that already has a result", () => {
    const p = leadResultProgress([row("no_answer", { invalid_number: true }), row("do_not_call"), row("new", { current_client: true })]);
    expect(p).toEqual({ withResult: 2, total: 2, held: 1, complete: true });
    expect(leadResultLabel(p)).toBe("All 2 leads have a result · 1 held");
  });

  it("is empty when every lead is held with no result", () => {
    const p = leadResultProgress([row("new", { true_dnc: true }), row(null, { import_review_required: true })]);
    expect(p).toEqual({ withResult: 0, total: 0, held: 2, complete: false });
    expect(leadResultLabel(p)).toBe("");
  });
});

describe("contactHoldLabel and hasLeadResult", () => {
  it("uses the same hold words the list shows", () => {
    expect(contactHoldLabel(null)).toBe("");
    expect(contactHoldLabel({ pool: "dialer" })).toBe("");
    expect(contactHoldLabel({ true_dnc: true })).toBe("Do not call");
    expect(contactHoldLabel({ current_client: true, invalid_number: true })).toBe("Existing client · Invalid number");
    expect(contactHoldLabel({ blocked: true })).toBe("Contact held");
    // in_bundle and already_sold are Lead Manager's pool words, never a hold on a lead an agent holds.
    expect(contactHoldLabel({ in_bundle: true, already_sold: true })).toBe("");
  });

  it("only the seven outcomes are results", () => {
    expect(hasLeadResult("new")).toBe(false);
    expect(hasLeadResult(null)).toBe(false);
    expect(hasLeadResult("No answer")).toBe(false);
    expect(hasLeadResult("no_answer")).toBe(true);
  });
});

describe("observeListClear", () => {
  const open = leadResultProgress([row("new"), row("sold")]);
  const done = leadResultProgress([row("no_answer"), row("sold")]);
  const empty = leadResultProgress([]);

  it("never fires on the first look, even at a complete list", () => {
    expect(observeListClear(CLEAR_WATCH_START, done, 0).fire).toBe(false);
    expect(observeListClear(CLEAR_WATCH_START, done, 3).fire).toBe(false);
  });

  it("fires once when a saved result takes the list from open to complete", () => {
    const first = observeListClear(CLEAR_WATCH_START, open, 0);
    const cleared = observeListClear(first.next, done, 1);
    expect(cleared.fire).toBe(true);
    // The same complete list looked at again (a refresh, a re-render) does not fire twice.
    expect(observeListClear(cleared.next, done, 1).fire).toBe(false);
    expect(observeListClear(cleared.next, done, 2).fire).toBe(false);
  });

  it("does not fire when the list completes without a save (a lead taken away)", () => {
    const first = observeListClear(CLEAR_WATCH_START, open, 2);
    expect(observeListClear(first.next, leadResultProgress([row("sold")]), 2).fire).toBe(false);
  });

  it("fires again only after the list reopens and another result clears it", () => {
    const first = observeListClear(CLEAR_WATCH_START, open, 0);
    const cleared = observeListClear(first.next, done, 1);
    const reopened = observeListClear(cleared.next, leadResultProgress([row("no_answer"), row("sold"), row("new")]), 1);
    expect(reopened.fire).toBe(false);
    expect(observeListClear(reopened.next, leadResultProgress([row("no_answer"), row("sold"), row("callback")]), 2).fire).toBe(true);
  });

  it("forgets the list while there is nothing to count", () => {
    const first = observeListClear(CLEAR_WATCH_START, open, 0);
    const gone = observeListClear(first.next, empty, 1);
    expect(gone).toEqual({ next: { complete: null, saves: 1 }, fire: false });
    expect(observeListClear(gone.next, done, 2).fire).toBe(false);
  });
});
