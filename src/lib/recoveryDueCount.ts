/**
 * How many of the signed-in person's recovery cases are due (2026-12-02).
 *
 * Source: client_service_due_count(), which answers for the caller only and returns one
 * number: open cases whose due time has passed and that have no upcoming booking. That is
 * the same rule as the "Due now" filter on /dashboard/client-service, so the two agree.
 *
 * The database returns NULL when it cannot tell who is asking. Anything that is not a
 * whole number of zero or more is treated as unknown and thrown, so a caller can never
 * mistake "could not read" for "nothing due".
 */
import { supabase } from "@/integrations/supabase/client";

/** Prefix for every cached due count. The worklist invalidates it after a case changes. */
export const RECOVERY_DUE_COUNT_KEY = ["client-service-due-count"] as const;
export const RECOVERY_QUEUE_PATH = "/dashboard/client-service";

export async function fetchRecoveryDueCount(): Promise<number> {
  const { data, error } = await supabase.rpc("client_service_due_count");
  if (error) throw error;
  if (typeof data !== "number" || !Number.isInteger(data) || data < 0) {
    throw new Error("The recovery due count came back without a number.");
  }
  return data;
}
