import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PropsWithChildren } from "react";
const api = vi.hoisted(() => ({rpc:vi.fn()}));
vi.mock("@/integrations/supabase/client", () => ({supabase:{rpc:api.rpc}}));
import { useAssignedDialWork } from "@/hooks/useAssignedDialWork";
import { useAssignedDialQueue } from "@/lib/assignedDialQueue";

const store = useAssignedDialQueue.getState;
const items = [{item_id:"one",label:"First"},{item_id:"two",label:"Second"}];
const wrapper = ({children}:PropsWithChildren) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const base = {userId:"agent",canDial:true,status:"paused",key:null as string|null,phone:null as string|null,leadId:null as string|null,now:Date.now(),dial:vi.fn().mockResolvedValue(true)};
beforeEach(() => {
  store().clear(); base.dial.mockClear();
  api.rpc.mockReset().mockImplementation(async (name:string) => ({
    error:null,data:name==="galaxy_assigned_dial_prepare" ? {phone:"6025550199",revealed_at:new Date().toISOString()} : {ok:true},
  }));
});
afterEach(() => { cleanup(); store().clear(); });
describe("assigned dialer queue", () => {
  it("only starts for the signed-in owner and one item at a time", async () => {
    store().load("other",items);
    const {rerender}=renderHook(p=>useAssignedDialWork(p),{initialProps:base,wrapper});
    expect(base.dial).not.toHaveBeenCalled();
    act(()=>store().load("agent",items));
    await waitFor(()=>expect(base.dial).toHaveBeenCalledTimes(1));
    rerender({...base,now:base.now+800});
    expect(base.dial).toHaveBeenCalledTimes(1);
  });
  it("waits for matching call and verified result before moving on", async () => {
    store().load("agent",items);
    const {result,rerender}=renderHook(p=>useAssignedDialWork(p),{initialProps:base,wrapper});
    await waitFor(()=>expect(base.dial).toHaveBeenCalledTimes(1));
    expect(result.current.captureOutcome("old","N",undefined,"",false)).toBe(false);
    rerender({...base,canDial:false,status:"incall",key:"new",phone:"6025550199",leadId:"123",now:Date.now()+1000});
    act(()=>expect(result.current.captureOutcome("new","N",undefined,"",false)).toBe(true));
    expect(store().queue?.items).toHaveLength(2);
    rerender({...base,canDial:false,now:Date.now()+5000});
    await waitFor(()=>expect(store().queue?.items).toHaveLength(1));
    rerender({...base,now:Date.now()+6000});
    await waitFor(()=>expect(base.dial).toHaveBeenCalledTimes(2));
  });
  it("stops if the server rejects a removed or held lead", async () => {
    api.rpc.mockResolvedValue({data:null,error:new Error("revoked")});
    store().load("agent",items);
    renderHook(()=>useAssignedDialWork(base),{wrapper});
    await waitFor(()=>expect(store().queue?.enabled).toBe(false));
    expect(base.dial).not.toHaveBeenCalled();
    expect(store().queue?.items).toHaveLength(2);
  });
});
