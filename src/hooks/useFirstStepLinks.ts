import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { FIRST_STEP_LINK_KEYS, firstStepLinksFromSettings, type FirstStepLinks } from "@/lib/firstStepsLinks";

/**
 * The Slack and Discord links a manager sends a new hire, read from the same system_settings keys Getting Started
 * reads (src/pages/GettingStarted.tsx), so the texted link and the page link cannot drift apart. The retired
 * onboarding-call link is no longer read (Sam ended onboarding calls 2026-12-09). Non-admins can read these keys:
 * the RLS policy on system_settings filters only anything matching secret|token|cookie|password|_key. A failed
 * read is an error, never blank links.
 */
export function useFirstStepLinks() {
  return useQuery({
    queryKey: ["first-step-links"],
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<FirstStepLinks> => {
      const { data, error } = await supabase.from("system_settings").select("key,value").in("key", Object.values(FIRST_STEP_LINK_KEYS));
      if (error) throw error;
      return firstStepLinksFromSettings(data ?? []);
    },
  });
}
