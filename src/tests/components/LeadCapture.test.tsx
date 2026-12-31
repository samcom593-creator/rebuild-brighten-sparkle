import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeadCapture } from "@/components/leads/LeadCapture";
import { captureProblem, offlineMessage } from "@/lib/leadCapture";
import { capturedDeal } from "@/lib/capturedDeal";
import { callStage } from "@/lib/callStages";

const storage = vi.hoisted(() => ({
  keys:new Map<string,CryptoKey>(), edits:new Map<string,unknown>(), rpc:vi.fn(),
}));
vi.mock("@/lib/looseSupabase",()=>({looseSupabase:{rpc:storage.rpc}}));
vi.mock("idb",()=>({openDB:async()=>({
  transaction:(name:"keys"|"edits")=>({store:{
    get:(key:string)=>storage[name].get(key),
    put:(value:CryptoKey,key:string)=>storage[name].set(key,value),
    delete:(key:string)=>storage[name].delete(key),
  }}),
  getAllKeys:()=>[...storage.edits.keys()],
  get:(_:string,key:string)=>storage.edits.get(key),
  put:(_:string,value:unknown,key:string)=>storage.edits.set(key,value),
})}));

function mount(actor:string,item="lead") {
  return render(<QueryClientProvider client={new QueryClient()}><LeadCapture actor={actor} item={item}/></QueryClientProvider>);
}

beforeEach(()=>{
  vi.stubGlobal("crypto",webcrypto);
  storage.rpc.mockReset();
  storage.edits.clear();
  vi.spyOn(navigator,"onLine","get").mockReturnValue(true);
});
afterEach(()=>{vi.restoreAllMocks(); vi.unstubAllGlobals();});

describe("Assigned call capture",()=>{
  it("saves one field on blur and reads it back after reopening",async()=>{
    const saved:Record<string,string>={};
    storage.rpc.mockImplementation(async(fn,args)=>{
      if (fn==="my_lead_capture") return {data:{...saved}};
      saved[args.p_field]=args.p_value;
      return {data:{ok:true}};
    });
    const first=mount("reopen");
    fireEvent.click(await screen.findByText("Quote"));
    const input=screen.getByLabelText("Carrier");
    fireEvent.change(input,{target:{value:"Test Life"}});
    fireEvent.blur(input);
    expect(await screen.findByText("Saved")).toBeVisible();
    first.unmount();
    mount("reopen");
    expect(await screen.findByLabelText("Carrier")).toHaveValue("Test Life");
  });

  it("encrypts offline edits and retries the original item after moving to the next one",async()=>{
    const network=vi.spyOn(navigator,"onLine","get").mockReturnValue(false);
    storage.rpc.mockResolvedValue({data:{ok:true}});
    const first=mount("offline","a");
    const input=await screen.findByLabelText("Bank name");
    fireEvent.change(input,{target:{value:"Synthetic Bank"}});
    fireEvent.blur(input);
    expect(screen.getAllByText(offlineMessage).length).toBeGreaterThan(0);
    await waitFor(()=>expect(storage.edits.size).toBe(1));
    expect(JSON.stringify([...storage.edits])).not.toContain("Synthetic Bank");
    expect(storage.keys.get("offline")?.extractable).toBe(false);
    first.unmount();
    mount("offline","b");
    expect(await screen.findByLabelText("Bank name")).toHaveValue("");
    network.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(()=>expect(storage.edits.size).toBe(0));
    expect(storage.rpc).toHaveBeenCalledWith("my_lead_capture_save",{
      p_item:"a",p_actor:"offline",p_field:"bank_name",p_value:"Synthetic Bank",
    });
  });

  it("checks routing digits, masks saved numbers and calls the audited endpoint only on Show",async()=>{
    expect(captureProblem("routing","021000021")).toBe("");
    for (const n of ["000000000","021000022","123"]) expect(captureProblem("routing",n)).toBeTruthy();
    storage.rpc.mockImplementation(async fn=>({data:fn==="my_lead_number_show"?"021000021":{routing:"0021"}}));
    mount("masked");
    fireEvent.click(await screen.findByText("Bank draft"));
    expect(screen.getByText("•••• 0021")).toBeVisible();
    expect(screen.getByLabelText("Routing number")).toHaveValue("");
    expect(storage.rpc).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"Show"}));
    expect(await screen.findByText("021000021")).toBeVisible();
    expect(storage.rpc).toHaveBeenLastCalledWith("my_lead_number_show",{p_item:"lead",p_field:"routing"});
    fireEvent.click(screen.getByRole("button",{name:"Hide"}));
    expect(screen.queryByText("021000021")).toBeNull();
  });

  it("keeps a quote through a callback and gives terminal results precedence",()=>{
    const attrs={call_stage:"quoted"};
    expect(callStage({status:"callback"})).toBe("reached");
    expect(callStage({status:"callback",attrs})).toBe("quoted");
    expect(callStage({status:"sold",attrs})).toBe("sold");
    expect(callStage({status:"bad_number",attrs})).toBe("bad_number");
  });

  it("carries a sale without private fields or instructions to send email",()=>{
    const seed=capturedDeal("lead",{pitch_price:"63",pitch_product:"Term",pitch_carrier:"Example",
      email:"sample@example.test",draft_day:"9",routing:"0021",account:"7890",health_notes:"private"},
      {firstName:"Test",lastName:"Sample",phone:"6025550101",state:"AZ",leadSource:"POS"});
    expect(seed.initialClient).toMatchObject({firstName:"Test",lastName:"Sample",phone:"6025550101",state:"AZ",contactEmail:"sample@example.test"});
    expect(seed.initialDeal).toMatchObject({carrierName:"Example",product:"Term",monthlyPremium:"63",draftDay:"9"});
    expect(JSON.stringify(seed)).not.toMatch(/routing|account|health_notes|clientEmail|replacesOldPolicy/);
  });
});
