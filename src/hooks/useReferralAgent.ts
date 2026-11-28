import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useReferralAgent(userId: string | undefined) {
  return useQuery({
    queryKey: ["referral-agent", userId],
    enabled: Boolean(userId),
    staleTime: 60_000,
    queryFn: async () => {
      if (!userId) return null;
      const { data, error } = await supabase.from("agents").select("id").eq("user_id", userId).limit(2);
      if (error) throw error;
      if (!data) throw new Error("The account lookup returned no result.");
      if (data.length > 1) throw new Error("Multiple agent records are linked to your account. Contact your admin.");
      return data[0]?.id ?? null;
    },
  });
}
