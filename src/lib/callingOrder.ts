import { isOpenLead } from "@/lib/leadBundles";
import { contactHoldLabel } from "@/lib/leadResultProgress";
import { leadResponsePriority } from "@/lib/leadResponsePriority";
import { leadHasPhone, type MyLeadRow } from "@/lib/myLeads";

type Candidate = MyLeadRow & { attempts?:number|null; last_dialed_at?:string|null };
const instant = (value?:string|null) => value ? Date.parse(value) || 0 : 0;

export function withinHours(row:Pick<Candidate,"attrs"|"callable_now">, now:number) {
  const close = row.attrs?.closes_at;
  return row.callable_now === true && (close === undefined || (typeof close === "string" && Date.parse(close) > now));
}

// Compute timestamps once per lead, never inside a comparison on the full book.
export function callingOrder<T extends Candidate>(leads: readonly T[], now:number, resume?:string) {
  return leads.flatMap(row => {
    if (!isOpenLead(row.status) || contactHoldLabel(row.attrs) || !withinHours(row,now) || !leadHasPhone(row)) return [];
    const response = leadResponsePriority(row,now);
    if (response.kind === "scheduled") return [];
    const tap = typeof row.attrs?.last_try === "string" ? instant(row.attrs.last_try) : 0;
    const last = Math.max(instant(row.last_dialed_at), tap, instant(row.status_at));
    const fresh = row.status === "new" && !row.attempts && !row.last_dialed_at && !tap;
    const due = response.kind === "overdue";
    return [{row, priority:row.item_id === resume ? -1 : due ? 0 : fresh ? 1 : 2,
      at:due ? response.sortAt ?? 0 : fresh ? -instant(row.granted_at) : last || Infinity}];
  }).sort((a,b)=>a.priority-b.priority || a.at-b.at).map(({row})=>row);
}

export function callBookmark(actor:string, item?:string) {
  const key = "my-leads:resume:"+actor;
  try {
    if (item !== undefined) {
      if (item) localStorage.setItem(key,item);
      else localStorage.removeItem(key);
    }
    return localStorage.getItem(key) ?? "";
  } catch {
    return item ?? "";
  }
}
