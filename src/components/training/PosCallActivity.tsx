import { useAuth } from "@/hooks/useAuth";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

interface Activity {
  logged_calls: number;
  recording_links: number;
  graded_calls: number;
  marked_sold: number;
}

export function PosCallActivity() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["pos-call-activity", user?.id],
    enabled: !!user,
    gcTime: 0,
    staleTime: 60_000,
    queryFn: async () => {
      const result = await supabase.rpc("pos_call_activity" as never);
      if (result.error) throw result.error;
      return (result.data as unknown as Activity[] | null)?.[0] ?? null;
    },
  });
  if (query.isError) return <button className="text-sm underline" onClick={() => void query.refetch()}>Retry POS call activity</button>;
  if (query.isPending) return <p className="text-sm text-muted-foreground">Loading POS call activity…</p>;
  if (!query.data) return null;
  const { logged_calls, recording_links, graded_calls, marked_sold } = query.data;
  return <p className="text-sm tabular-nums">{logged_calls} logged calls · {recording_links} recording links · {graded_calls} graded · {marked_sold} marked sold in the dialer</p>;
}
