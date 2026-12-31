import { describe, expect, it } from "vitest";
import { leadChoices, leadKinds, type LeadFilters } from "@/lib/leadChoices";
import { stageKeys } from "@/lib/callStages";

const leads = Array.from({length:3000}, (_,i) => ({
  item_id:String(i), bundle_id:i%2 ? "one" : "two", bundle_name:i%2 ? "Mortgage" : "Veterans",
  first_name:i === 2999 ? "Unique" : "Fixture", last_name:null, email:null, quality_reason:null,
  state:i%3 ? "TX" : "AZ", status:i%7 ? "new" : "sold",
  attrs:{pos_source:i%2 ? "Sample Life" : "Demo", call_stage:i%5 ? "new" : "quoted", chargeback:i%11 === 0},
}));
const base: LeadFilters = { search:"", state:"", pack:"", carrier:"", kind:"", source:"", age:"", departed:false, view:"open", stage:null };
const choose = (changes: Partial<LeadFilters>) => leadChoices(leads, {...base,...changes}, (row,view) => view === "all" || row.status === "new");

describe("My Leads counts on a complete assignment", () => {
  it("predicts the list after every choice, keeping other filters", () => {
    const filter = {state:"AZ",pack:"one"};
    const counts = choose(filter);
    for (const [kind] of leadKinds) expect(counts.kind.get(kind)).toBe(choose({...filter,kind}).matched.length);
    for (const stage of stageKeys) expect(counts.stage.get(stage)).toBe(choose({...filter,stage}).matched.length);
    for (const [pack] of counts.packs) expect(counts.pack.get(pack)).toBe(choose({...filter,pack}).matched.length);
    for (const [carrier,n] of counts.carrier.counts) expect(n).toBe(choose({...filter,carrier}).matched.length);
    expect(counts.carrier.counts.get("Demo")).toBe(0);
    expect(counts.kind.get("type-fex")).toBe(0);
  });
  it("matches the last row and moves it between counts after Sold", () => {
    const filter = {search:"Unique"};
    const row = choose(filter).matched[0];
    expect(row.item_id).toBe("2999");
    const changed = {...row, status:"sold"};
    const counts = leadChoices([changed],base, (lead,view) => view === "all" || lead.status === "new");
    expect(counts.matched).toHaveLength(0);
    expect(counts.stage.get("sold")).toBe(1);
    expect(counts.pack.get("one")).toBe(0);
  });
});
