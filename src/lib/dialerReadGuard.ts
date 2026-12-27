import { supabase } from "@/integrations/supabase/client";

type DialerRead = "galaxy_my_dialer_merge_asks" | "galaxy_my_dialer_state";
type Query = { abortSignal(signal: AbortSignal): PromiseLike<{data: unknown; error: unknown}> };

// These RPCs are absent from generated types. Keep cancellation scoped to reads.
export function dialerQuery(name: DialerRead, signal: AbortSignal) {
  return (supabase as unknown as { rpc(fn: DialerRead): Query }).rpc(name).abortSignal(signal);
}

/** One outstanding read per listener. Timers skip busy ticks. Live signals
 * received during a read get one trailing refresh so a new ask isn't lost. */
export function dialerReadGuard<T>(
  fetchRow: (signal: AbortSignal) => PromiseLike<{ data: T; error: unknown }>,
  accept: (value: T) => void,
  failed: () => void,
  timeoutMs: number,
) {
  let active: AbortController | null = null;
  let stopped = false;
  let trailing = false;
  let retryAt = 0;
  let failures = 0;
  let generation = 0;
  function recovered() {
    generation++;
    failures = 0;
    retryAt = 0;
  }
  async function read(live = false) {
    if (stopped) return;
    if (active) {
      trailing ||= live;
      return;
    }
    if (!live && Date.now() < retryAt) return;
    const request = new AbortController();
    const started = generation;
    active = request;
    const timer = window.setTimeout(() => request.abort(), timeoutMs);
    try {
      const result = await fetchRow(request.signal);
      if (stopped || started !== generation) return;
      if (result.error || request.signal.aborted) throw new Error("Dialer read unavailable");
      recovered();
      accept(result.data);
    } catch {
      if (!stopped && started === generation) {
        failures++;
        retryAt = Date.now() + Math.min(15_000, 2_000 * 2 ** Math.min(3, failures - 1)) + Math.random() * 500;
        failed();
      }
    } finally {
      window.clearTimeout(timer);
      active = null;
      if (trailing && !stopped) {
        trailing = false;
        void read(true);
      }
    }
  }
  return { read, recovered, stop() { stopped = true; active?.abort(); } };
}
