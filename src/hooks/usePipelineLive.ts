import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Share rows carry change receipts only. Re-read the authorized client on
 * every change, including revocation, and catch up after a reconnect. */
export function usePipelineLive(userId: string | undefined, clientId?: string) {
  const cache = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let retry: ReturnType<typeof setInterval> | undefined;
    const refresh = () => {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const keys = clientId
          ? ["client-detail", "client-detail-override", "client-pipeline-activity", "producer-client-calls", "pipeline-jv-partners"]
          : ["client-pipeline", "client-pipeline-overrides"];
        for (const key of keys) void cache.invalidateQueries({ queryKey: clientId ? [key, clientId] : [key] });
      }, 200);
    };
    const channel = supabase.channel(`pipeline-jv-${userId}-${clientId ?? "list"}`)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "pipeline_deal_shares",
        ...(clientId ? { filter: `client_id=eq.${clientId}` } : {}),
      }, refresh)
      .subscribe((status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          clearInterval(retry);
          retry = undefined;
          refresh();
        } else if (!retry && (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED")) {
          retry = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 30_000);
        }
      });
    return () => {
      disposed = true;
      void supabase.removeChannel(channel);
      clearInterval(retry);
      clearTimeout(timer);
    };
  }, [cache, clientId, userId]);
}
