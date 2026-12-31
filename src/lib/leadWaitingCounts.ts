import { supabase } from "@/integrations/supabase/client";
import type { LeadsWaiting } from "@/lib/myLeads";

export type LeadWaitingCounts = LeadsWaiting & { posWaiting: number };

const fields = [
  "open", "toCall", "callbacks", "neverCalled", "closedHours", "scheduled",
  "followupsWithoutTime", "held", "posWaiting",
] as const;

function validCounts(value: unknown): value is LeadWaitingCounts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const counts = value as LeadWaitingCounts;
  if (!fields.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) return false;
  return counts.open === counts.toCall + counts.closedHours + counts.scheduled + counts.held &&
    counts.posWaiting <= counts.toCall &&
    counts.callbacks + counts.neverCalled + counts.followupsWithoutTime <= counts.toCall;
}

// Keep Home independent of the masked work list, even on a failed read.
export async function fetchLeadWaitingCounts(): Promise<LeadWaitingCounts> {
  const { data, error } = await supabase.rpc("my_lead_waiting_counts" as never);
  if (error || !validCounts(data)) throw new Error("Your lead counts could not be loaded.");
  return data;
}
