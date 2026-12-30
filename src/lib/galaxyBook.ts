import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { completeRows } from "@/lib/dashboardRecords";

/**
 * Sales saved in Galaxy, for the Book of Business table.
 *
 * The table used to list only two imports. The AgentLink one stopped on October 2, 2026, so no sale posted in Galaxy
 * ever appeared. Rows marked as a duplicate of another sale are left out. Row security decides who sees what;
 * agentIds narrows it further to the viewer's own team.
 */
export type GalaxySale = Pick<Tables<"deals">,
  "id" | "agent_id" | "carrier_id" | "client_first_name" | "client_last_name" | "client_phone" | "client_dob" | "product_sold" |
  "policy_number" | "monthly_premium" | "annual_premium" | "face_amount" | "effective_date" | "status" | "source" | "pipeline_stage" |
  "external_deal_id" | "policy_status_standard" | "status_updated_at" | "synced_to_insuracloud_at" | "insuracloud_sync_error" |
  "pipeline_client_id" | "posted_at" | "created_at">;

export async function loadGalaxySales(agentIds: readonly string[] | null): Promise<GalaxySale[]> {
  if (agentIds !== null && agentIds.length === 0) return [];
  return completeRows((from, to) => {
    let query = supabase.from("deals")
      .select("id,agent_id,carrier_id,client_first_name,client_last_name,client_phone,client_dob,product_sold,policy_number,monthly_premium,annual_premium,face_amount,effective_date,status,source,pipeline_stage,external_deal_id,policy_status_standard,status_updated_at,synced_to_insuracloud_at,insuracloud_sync_error,pipeline_client_id,posted_at,created_at")
      .neq("status", "draft").is("duplicate_of_deal_id", null);
    if (agentIds !== null) query = query.in("agent_id", [...agentIds]);
    return query.order("id", { ascending: true }).range(from, to);
  }, row => row.id);
}

/** "TA-909 389" and "ta909389" are the same policy. Blank numbers never match each other. */
export function policyKey(policyNumber: string | null | undefined): string {
  return (policyNumber ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * One list, each policy once. A sale posted in Galaxy ("apex_native") replaces its imported copy, because it is the
 * record people keep up to date. Older records that were copied into Galaxy only fill gaps: the import has their status.
 */
export function mergeBook<S extends { source: string | null; policy_number: string | null }, I extends { policy_number: string | null }>(
  sales: readonly S[], imported: readonly I[],
): Array<S | I> {
  const posted = new Set(sales.filter(sale => sale.source === "apex_native").map(sale => policyKey(sale.policy_number)).filter(Boolean));
  const kept = imported.filter(row => !posted.has(policyKey(row.policy_number)));
  const listed = new Set(kept.map(row => policyKey(row.policy_number)).filter(Boolean));
  return [...sales.filter(sale => sale.source === "apex_native" || !listed.has(policyKey(sale.policy_number))), ...kept];
}
