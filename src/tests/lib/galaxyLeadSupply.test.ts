import { describe, expect, it } from "vitest";
import { readProduct, readEvolve } from "../../../api/dialer-lead-prices";
import { lowestByState } from "@/components/dialer/GalaxyLeadSupply";
import { moveTarget, type DialLine } from "@/lib/galaxyDialPulse";

describe("low lead inventory", () => {
  const tag = '<div id="productMeta" data-product-id="vet" data-maintenance="0" data-stock-mode="1" data-min-states="1" data-fixed-pack="0" data-tiers="[]" data-base-price="1" data-min-qty="150" data-stock-map="{&quot;MD&quot;:144,&quot;MA&quot;:240}">';
  it("compares eligible orders using the purchase price and preserves the assigned state", () => {
    const stocked = readProduct(tag, "vet", "Veterans");
    expect(stocked.map(q => q.state)).toEqual(["MA"]);
    expect(lowestByState(stocked, ["MD"])).toEqual([]);
    expect(readProduct(tag.replace('data-min-states="1"', 'data-min-states="5"'), "vet", "Veterans")).toEqual([]);
    const md = { ...stocked[0], state: "MD", price: 3 };
    expect(lowestByState([...stocked, md, { ...md, minimum: 50 }], ["MD"])[0].minimum).toBe(50);
  });
  it("distinguishes supplier-listed states from confirmed inventory", () => {
    const page = '<div class="commerce-price"><strong>$0.10</strong><span>per lead, before tax</span><span class="commerce-small">Minimum <!-- -->500</span><button aria-pressed="false"><span>MD</span></button>';
    expect(readEvolve(page, "source", "Starter")[0]).toMatchObject({ state: "MD", price: 0.1, minimum: 500, quantity: null });
    expect(() => readEvolve("", "source", "Starter")).toThrow();
  });
  it("leaves an empty ready line after one minute only when another assigned line has leads of the same type", () => {
    const line: DialLine = { id: "GXMDVET", on: true, ready: 0, dials: 10, live: 0, drops: 0, live10: 0, dialed10: 10 };
    const args = { campaign: line.id, readySince: 1, now: 60_001, tried: [], lines: [line] };
    expect(moveTarget(args)).toBeNull();
    expect(moveTarget({ ...args, lines: [line, { ...line, id: "GXMDGEN", ready: 20 }] })).toBeNull();
    expect(moveTarget({ ...args, lines: [line, { ...line, id: "GXAZVET", ready: 20 }] })).toBe("GXAZVET");
  });
});
