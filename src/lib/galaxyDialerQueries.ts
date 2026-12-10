import { supabase } from "@/integrations/supabase/client";
import type { DialerSession, MyDialerLeads } from "@/lib/galaxyDialer";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

/** Shared by the dialer page and the line held above every page, so both read one cached answer. */
export const DIALER_SESSION_KEY = ["galaxy-dialer-session"] as const;
export const MY_DIALER_LEADS_KEY = ["galaxy-dialer", "my-leads"] as const;

export async function loadDialerSession(): Promise<DialerSession> {
  const { data, error } = await client.rpc("galaxy_my_dialer_session");
  if (error) throw new Error(error.message);
  return data as DialerSession;
}

/** The dialer's own count of leads in this person's campaigns. */
export async function loadMyDialerLeads(): Promise<MyDialerLeads> {
  const { data, error } = await client.rpc("galaxy_my_dialer_leads");
  if (error) throw new Error(error.message);
  return data as MyDialerLeads;
}

/** The Galaxy phone would not connect for this agent: the Mac puts their seat back on the dialer's own phone. */
export async function reportPhoneFailed(reason: string): Promise<boolean> {
  const { data, error } = await client.rpc("galaxy_dialer_phone_failed", { p_reason: reason.slice(0, 120) });
  if (error) return false;
  return !!(data as { switched?: boolean } | null)?.switched;
}
