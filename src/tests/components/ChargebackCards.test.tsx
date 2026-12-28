import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi } from "vitest";
import { ChargebackCards } from "@/components/leads/ChargebackCards";
import { supabase } from "@/integrations/supabase/client";

vi.mock("@/hooks/useAuth",()=>({useAuth:()=>({user:{id:"viewer"}})}));
it("collapses adjustments and refuses a different carrier on a shared number",async()=>{
  const entries = ["A1","B2","A1","C3"].map(policy_number=>({carrier:"Ethos",policy_number,chargeback_on:"2026-10-15",last_seen_on:"2026-10-19"}));
  const policies = [
    {carrier:"Ethos",client_name:"First Client",policy_number:"A1",policy_key:"a1",monthly_premium:80,effective_on:"2024-01-01"},
    {carrier:"Ethos",client_name:"Second Client",policy_number:"B2",policy_key:"b2",monthly_premium:140,effective_on:"2025-01-01"},
    {carrier:"Combined",client_name:"Unrelated Client",policy_number:"C3",policy_key:"c3",monthly_premium:500},
  ];
  const base = {select:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis()};
  vi.mocked(supabase.from).mockReturnValueOnce({...base,range:vi.fn().mockResolvedValue({data:entries})} as never)
    .mockReturnValueOnce({...base,in:vi.fn().mockResolvedValue({data:policies})} as never);
  render(<QueryClientProvider client={new QueryClient()}><ChargebackCards/></QueryClientProvider>);
  expect(await screen.findByRole("heading",{name:"Chargebacks (3)"})).toBeVisible();
  expect(screen.queryByText("Unrelated Client")).toBeNull();
  const list = ()=>screen.getAllByRole("listitem").map(item=>item.textContent?.slice(0,10));
  fireEvent.change(screen.getByLabelText("Sort policies"),{target:{value:"premium"}});
  expect(list()).toEqual(["Ethos · B2","Ethos · A1","Ethos · C3"]);
  fireEvent.change(screen.getByLabelText("Sort policies"),{target:{value:"old"}});
  expect(list()).toEqual(["Ethos · A1","Ethos · B2","Ethos · C3"]);
});

it("says on each card why it can or cannot be dropped",async()=>{
  const numbers = ["A1","B2","C3","D4","E5","F6","G7"];
  const words = ["Ready to drop","Cannot drop · No phone on file","Cannot drop · Has a live policy","Cannot drop · Do not call",
    "Cannot drop · Charged back under 7 days ago","Cannot drop · Already in a pack","Cannot drop · Credited to another agent"];
  const statuses = ["ready","no_phone","live_policy","dnc","recent","in_pack","other_agent"];
  const base = {select:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis()};
  vi.mocked(supabase.from).mockReturnValueOnce({...base,range:vi.fn().mockResolvedValue({data:numbers.map(policy_number=>({carrier:"Ethos",policy_number,chargeback_on:"2026-10-15",last_seen_on:"2026-10-19"}))})} as never)
    .mockReturnValueOnce({...base,in:vi.fn().mockResolvedValue({data:[]})} as never);
  vi.mocked(supabase.rpc).mockResolvedValueOnce({data:numbers.map((policy_number,i)=>({carrier:"Ethos",policy_number,status:statuses[i]})),error:null} as never);
  render(<QueryClientProvider client={new QueryClient()}><ChargebackCards action={<a href="/dashboard/lead-manager?drop=chargebacks">Drop chargebacks</a>}/></QueryClientProvider>);
  expect(await screen.findByText("1 of 7 can be dropped now. Each card says why the rest cannot.")).toBeVisible();
  for (const text of words) expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByRole("link",{name:"Drop chargebacks"})).toBeVisible();
});

it("keeps the cards when the drop status fails to load",async()=>{
  const base = {select:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis()};
  vi.mocked(supabase.from).mockReturnValueOnce({...base,range:vi.fn().mockResolvedValue({data:[{carrier:"Ethos",policy_number:"A1",chargeback_on:"2026-10-15",last_seen_on:"2026-10-19"}]})} as never)
    .mockReturnValueOnce({...base,in:vi.fn().mockResolvedValue({data:[]})} as never);
  vi.mocked(supabase.rpc).mockResolvedValueOnce({data:null,error:{message:"down"}} as never);
  render(<QueryClientProvider client={new QueryClient()}><ChargebackCards/></QueryClientProvider>);
  expect(await screen.findByText(/Drop status unavailable/)).toBeVisible();
  expect(await screen.findByText("Ethos · A1")).toBeVisible();
});
