import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { looseSupabase } from "@/lib/looseSupabase";
import { MY_LEADS_QUERY_KEY } from "@/lib/myLeads";
import { bankNumber, captureQueue, isCallEdit, offlineMessage, type Capture } from "@/lib/leadCapture";

const groups = [
  ["Contact", [
    ["email","Email","email"], ["second_phone","Second phone","tel"], ["date_of_birth","Date of birth","date"],
    ["street_address","Street address"], ["city","City"], ["zip_code","ZIP code","numeric"],
    ["best_time_to_call","Best time to call back"],
  ]],
  ["Quote", [
    ["desired_coverage","Coverage wanted ($)","decimal"], ["monthly_budget","Monthly budget ($)","decimal"],
    ["pitch_carrier","Carrier"], ["pitch_product","Product"], ["pitch_price","Quoted monthly premium ($)","decimal"],
  ]],
  ["Application", [
    ["beneficiary_first_name","Beneficiary first name"], ["beneficiary_last_name","Beneficiary last name"],
    ["beneficiary_relationship","Relationship"], ["health_notes","Health notes · private","notes"],
  ]],
  ["Bank draft", [
    ["bank_name","Bank name"], ["bank_account_type","Account type","select"], ["draft_day","Draft day (1 to 28)","numeric"],
    ["routing","Routing number","numeric"], ["account","Account number","numeric"],
  ]],
  ["Notes", [["communication_notes","Client notes","notes"]]],
] as const;

function PrivateNumber({ item, field, last }: { item:string; field:string; last:string }) {
  const [shown,setShown] = useState("");
  const [failed,setFailed] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    const hide = () => { request.current++; setShown(""); };
    const timer = shown ? window.setTimeout(hide, 15000) : undefined;
    document.addEventListener("visibilitychange",hide);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange",hide); };
  }, [shown]);
  const show = async () => {
    if (shown) { setShown(""); return; }
    const version = ++request.current;
    try {
      const { data,error } = await looseSupabase.rpc<string>("my_lead_number_show",{ p_item:item,p_field:field });
      if (version !== request.current) return;
      if (error || !data) throw new Error("Unavailable");
      setFailed(false);
      setShown(data);
    } catch { setFailed(true); }
  };
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <span className="tabular-nums" data-sentry-mask>{shown || "•••• " + last}</span>
    <Button type="button" size="sm" className="min-h-11" variant="outline" onClick={() => void show()}>{shown ? "Hide" : "Show"}</Button>
    {failed && <span role="alert">Number unavailable.</span>}
  </div>;
}

export function LeadCapture({ item, actor, onDetails }: {
  item:string; actor:string; onDetails?:(values:Capture, item:string)=>void;
}) {
  const qc = useQueryClient();
  const [values,setValues] = useState<Capture>({});
  const [status,setStatus] = useState<Capture>({});
  const [masked,setMasked] = useState<Capture>({});
  const [state,setState] = useState<"loading"|"ready"|"error"|"unavailable">("loading");
  const [attempt,setAttempt] = useState(0);
  const [durable,setDurable] = useState(true);
  const queue = captureQueue(actor);
  useEffect(() => {
    let live = true;
    const confirmed:Capture = {};
    const unsubscribe = queue.subscribe(n => {
      if (n.item !== item || isCallEdit(n.field)) return;
      setStatus(s => ({...s,[n.field]:n.status}));
      if (n.value === undefined) return;
      confirmed[n.field] = n.value;
      if (n.client) confirmed.client_id = n.client;
      if (bankNumber(n.field)) setMasked(m => ({...m,[n.field]:n.value!}));
      setValues(v => ({...v,client_id:n.client ?? v.client_id,[n.field]:bankNumber(n.field) ? "" : n.value!}));
      if (["pitch_carrier","pitch_product","pitch_price","beneficiary_first_name","beneficiary_last_name",
        "beneficiary_relationship","health_notes","bank_name","bank_account_type","draft_day","routing","account"].includes(n.field)) {
        void qc.invalidateQueries({queryKey:["lead-call-today"]});
        void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY});
      } else if (n.field === "email") void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY});
    });
    const load = async () => {
      const [storage,{data,error}] = await Promise.all([queue.ready,looseSupabase.rpc<Capture>("my_lead_capture",{p_item:item})]);
      if (!live) return;
      setDurable(storage);
      if ((error as {code?:string} | null)?.code === "PGRST202") { setState("unavailable"); return; }
      if (error || !data) { setState("error"); return; }
      const {routing,account,...rest} = {...data,...confirmed};
      setMasked({routing,account});
      const pending = queue.drafts(item).filter(edit=>!isCallEdit(edit.field));
      for (const e of pending) rest[e.field] = e.value;
      setValues(rest);
      setStatus(Object.fromEntries(pending.map(e => [e.field,navigator.onLine ? "Saving…" : offlineMessage])));
      setState("ready");
    };
    void load().catch(() => { if (live) setState("error"); });
    return () => { live = false; unsubscribe(); };
  },[queue,item,attempt,qc]);
  useEffect(() => {
    if (state !== "ready" || !onDetails) return;
    const {client_id,first_name,last_name,date_of_birth,state:region,email,pitch_carrier,pitch_product,pitch_price,draft_day,desired_coverage} = values;
    onDetails({client_id,first_name,last_name,date_of_birth,state:region,email,pitch_carrier,pitch_product,pitch_price,draft_day,desired_coverage,
      monthly_budget:values.monthly_budget,beneficiary:[values.beneficiary_first_name,values.beneficiary_last_name].filter(Boolean).join(" "),
      account_last:masked.account,bank_name:values.bank_name,communication_notes:values.communication_notes},item);
  },[values,state,onDetails,masked.account,item]);

  if (state === "unavailable") return null;
  if (state === "loading") return <div className="space-y-1">{groups.map(([title]) => <Skeleton key={title} className="h-11 w-full"/>)}</div>;
  if (state === "error") return <Button variant="outline" type="button" onClick={() => setAttempt(a=>a+1)}>Retry loading client fields</Button>;
  return <section className="grid min-w-0 grid-cols-3 gap-1 text-card-foreground md:grid-cols-1 [&>p]:col-span-full" aria-label="Save during the call" data-sentry-block>
    {!durable && <p role="alert">Keep this page open until saved. Device storage unavailable.</p>}
    {Object.values(status).includes(offlineMessage) && <p className="p-2 text-sm" role="status">{offlineMessage}</p>}
    {groups.map(([title,fields]) => <details key={title} className="min-w-0 rounded-xl border bg-card open:col-span-full" onToggle={event=>{
      const section = event.currentTarget;
      if (!section.open) return;
      const controls = section.querySelectorAll<HTMLElement>("input,textarea,select");
      const index = fields.findIndex(field => !values[field[0]] && !masked[field[0]]);
      const target = controls[Math.max(0,index)];
      target?.focus({preventScroll:true});
      target?.scrollIntoView?.({block:"center",behavior:"instant"});
    }}>
      <summary className="min-h-11 cursor-pointer px-1.5 py-3 text-xs sm:px-3 sm:text-sm font-medium">{title}</summary>
      <div className="grid min-w-0 gap-3 px-3 pb-3 sm:grid-cols-2">
        {fields.map(([field,label,kind]) => {
          const secret = bankNumber(field);
          const props = {
            value:values[field] ?? "", "aria-label":label, autoComplete:"off", spellCheck:false,
            onChange:(e:React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
              const value = e.target.value;
              setValues(v=>({...v,[field]:value}));
              queue.change(item,field,value);
            },
            onBlur:()=>queue.blur(item,field),
          };
          return <div key={field} className="min-w-0 space-y-1">
            <div className="flex flex-wrap justify-between gap-1 text-xs">
              <span>{label}</span>
              <span className={status[field] === "Saved" ? "text-primary" : "text-muted-foreground"} aria-live="polite">{status[field]}</span>
            </div>
            {secret && masked[field] && !props.value && <PrivateNumber key={masked[field]} item={item} field={field} last={masked[field]}/>}
            {kind === "notes" ? <textarea {...props} className="w-full rounded-md border bg-background p-2" maxLength={3000} rows={3}/>
              : kind === "select" ? <select {...props} className="h-11 w-full rounded-md border bg-background px-2">
                <option value="">Choose account type</option><option>Checking</option><option>Savings</option>
              </select>
              : <Input {...props} className="min-h-11 min-w-0 text-base" maxLength={field === "routing" ? 9 : field === "account" ? 17 : 254}
                  type={secret ? "password" : kind === "date" || kind === "email" || kind === "tel" ? kind : "text"}
                  placeholder={secret && masked[field] ? "Replace number" : undefined}
                  inputMode={kind === "numeric" || kind === "decimal" ? kind : undefined}/>}
          </div>;
        })}
      </div>
    </details>)}
  </section>;
}
