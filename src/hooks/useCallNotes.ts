import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { captureQueue, noteField, offlineMessage, resultField, stageField } from "@/lib/leadCapture";
import { MY_LEADS_QUERY_KEY } from "@/lib/myLeads";
import { looseSupabase } from "@/lib/looseSupabase";

export type CardNotes = {
  email_on_file?:boolean; bank_on_file?:boolean; pitch_price?:string|number;
  pitch_carrier?:string; monthly_budget?:string|number; beneficiary?:string;
  account_last?:string; communication_notes?:string;
};
export type DisplayRow = {item_id:string; granted_at:string|null; attrs:Record<string,unknown>|null; email:string|null};

export function useCallNotes(actor:string|undefined, rows:DisplayRow[]) {
  const opened = rows.filter(row=>row.attrs?.contact_locked === false);
  const ids = opened.map(row=>row.item_id);
  return useQuery({
    queryKey:["lead-card-notes",actor,opened.map(row=>[row.item_id,row.granted_at])],
    enabled:!!actor && ids.length > 0, retry:false, staleTime:15000, gcTime:0,
    queryFn:async()=>{
      const {data,error} = await looseSupabase.rpc<Record<string,CardNotes>>("my_lead_card_notes",{p_items:ids});
      if (error || !data) throw new Error("Client notes unavailable");
      return data;
    },
  });
}

// Keep a pending edit visible after the agent advances, closes the run or reloads.
export function useCallSync(actor?:string) {
  const qc = useQueryClient();
  const [notes,setNotes] = useState<Record<string,string>>({});
  const [message,setMessage] = useState("");
  useEffect(()=>{
    setNotes({});
    setMessage("");
    if (!actor) return;
    const queue = captureQueue(actor);
    let live = true;
    const notices = new Map<string,string>();
    void queue.ready.then(ok=>{
      if (!live) return;
      const edits = queue.all();
      setNotes(current=>({...Object.fromEntries(edits.filter(e=>e.field===noteField).map(e=>[e.item,e.value])),...current}));
      if (!ok && edits.length) setMessage("Keep this page open until saved. Device storage unavailable.");
      else if (edits.some(e=>e.field!==noteField)) setMessage("Changes waiting to send.");
    });
    const unsubscribe = queue.subscribe(n=>{
      const key = n.item+"/"+n.field;
      if (n.status === "Saved") {
        notices.delete(key);
        if (n.field === resultField) setNotes(old=>({...old,[n.item]:""}));
        if ((n.field === resultField || n.field === stageField) && n.replayed) {
          void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY});
          void qc.invalidateQueries({queryKey:["lead-call-today"]});
        } else void qc.invalidateQueries({queryKey:["lead-card-notes",actor]});
      } else if (n.status !== "Saving…") {
        notices.set(key,n.status === offlineMessage ? "Changes waiting to send. They will save when you reconnect." : n.status);
      }
      setMessage([...notices.values()][0] ?? "");
    });
    return ()=>{live=false;unsubscribe();};
  },[actor,qc]);
  const editNote = (item:string,value:string) => {
    setNotes(current=>({...current,[item]:value}));
    if (actor) captureQueue(actor).change(item,noteField,value);
  };
  return {notes, setNotes, editNote, message};
}
