import { useCallback, useEffect, useRef, useState } from "react";
import { looseSupabase } from "@/lib/looseSupabase";

/** Serialize changed-field patches. A slow response can never overwrite a
 * newer edit. Manual completion drains the same queue before posting an outcome. */
export function useSharedFieldSave(clientId: string, enabled: boolean) {
  const queue = useRef<Record<string, string>>({});
  const active = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const mounted = useRef(true);
  const [status, setStatus] = useState("");
  const show = (value: string) => { if (mounted.current) setStatus(value); };
  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    if (active.current) return active.current;
    if (!Object.keys(queue.current).length) return Promise.resolve();
    const write = async () => {
      while (Object.keys(queue.current).length) {
        const fields = queue.current;
        queue.current = {};
        try {
          const { error } = await looseSupabase.rpc("pipeline_save_shared_fields", {p_client_id:clientId, p_fields:fields});
          if (error) throw error;
        } catch (error) {
          queue.current = {...fields, ...queue.current};
          show("Live save failed. Your edits are still here.");
          throw error;
        }
      }
      show("Saved to both pipelines");
    };
    active.current = write().finally(() => { active.current = null; });
    return active.current;
  }, [clientId]);
  const stage = (key: string, value: string) => {
    if (!enabled) return;
    queue.current[key] = value;
    show("Saving to both pipelines…");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(() => { show("Live save failed. Your edits are still here."); }); }, 800);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      void flush().catch(() => console.warn("Final shared call-sheet save failed."));
    };
  }, [flush]);
  return {stage, flush, status};
}
