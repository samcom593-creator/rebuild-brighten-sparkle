import { describe, expect, it } from "vitest";
import { callingOrder, withinHours } from "@/lib/callingOrder";

const now = Date.parse("2026-12-30T19:00:00Z");
const at = (hours:number) => new Date(now+hours*3600000).toISOString();
const lead = (item_id:string, status="new", attrs:Record<string,unknown>={}) => ({
  item_id, status, granted_at:at(-12), attrs:{has_phone:true,closes_at:at(6),...attrs}, callable_now:true,
});

describe("Call leads",()=>{
  it("puts due promises first, then newest untried names, then the longest wait since a try",()=>{
    const rows = [
      {...lead("retry"),attempts:2,last_dialed_at:at(-4)},
      {...lead("newest"),granted_at:at(-2)},
      {...lead("no answer","no_answer",{callback_at:at(-9)}),status_at:at(-6)},
      lead("later","appointment",{callback_at:at(1)}),
      lead("due now","callback",{callback_at:at(0)}),
      lead("app tap","new",{dial_taps:1,last_try:at(-1)}),
      lead("earlier","callback",{callback_at:at(-1)}),
      lead("older"),
    ];
    expect(callingOrder(rows,now).map(r=>r.item_id)).toEqual(["earlier","due now","newest","older","no answer","retry","app tap"]);
    expect(callingOrder(rows,now,"retry")[0].item_id).toBe("retry");
  });

  it("never restores a blocked, expired, unknown, future or completed lead",()=>{
    const rows = [
      {...lead("closed"),callable_now:false},lead("at close","new",{closes_at:at(0)}),
      lead("no verdict","new",{closes_at:null}),lead("held","new",{blocked:true}),
      lead("dnc","new",{dnc:true}),lead("wrong number","new",{has_phone:false}),
      lead("sold","sold"),lead("future","callback",{callback_at:at(1)}),
    ];
    for (const row of rows) expect(callingOrder(rows,now,row.item_id)).toEqual([]);
    expect(withinHours(lead("ok"),now)).toBe(true);
    expect(withinHours(lead("ok"),now+6*3600000)).toBe(false);
  });
});
