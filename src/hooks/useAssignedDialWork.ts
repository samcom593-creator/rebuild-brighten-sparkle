import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { assignedQueueFor, useAssignedDialQueue } from "@/lib/assignedDialQueue";
import { finishAssignedDial, prepareAssignedDial } from "@/lib/assignedDialApi";
import { MY_LEADS_QUERY_KEY } from "@/lib/myLeads";
import { recordDialTap } from "@/lib/leadDialTap";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

type Work = {
  serial: number; item: string; previous: string | null; at: number;
  phone?: string; reveal?: string; key?: string; lead?: string;
  outcome?: { code: string; when?: Date; note?: string; stop: boolean };
  failed?: boolean;
};
type Input = {
  userId?: string; canDial: boolean; status: string | null; key: string | null;
  phone: string | null; leadId?: string | null; now: number;
  dial: (phone: string, label: string) => Promise<boolean>;
};
const liveStatus = (status: string | null) => status === "incall" || status === "dead" || status === "dispo";
export function useAssignedDialWork(input: Input) {
  const queue = useAssignedDialQueue(s => assignedQueueFor(s.queue, input.userId));
  const work = useRef<Work | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const alive = useRef(true);
  const syncing = useRef(false);
  const lastSync = useRef(0);
  const [, render] = useState(0);
  const qc = useQueryClient();
  const changed = () => render(n => n + 1);
  const store = useAssignedDialQueue.getState;
  const current = (w: Work) => alive.current && work.current === w && assignedQueueFor(store().queue, latest.current.userId)?.serial === w.serial;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (work.current) store().pause("Line disconnected. Check the last lead before continuing."); };
  }, []);
  useEffect(() => {
    const w = work.current;
    if (!queue) return;
    if (!w) {
      if (!queue.enabled || !queue.items.length || !input.canDial) return;
      const item = queue.items[0];
      const attempt: Work = {serial:queue.serial, item:item.item_id, previous:input.key, at:Date.now()};
      work.current = attempt;
      changed();
      useDialerEngine.getState().markManualControl(true);
      void (async () => {
        try {
          const prepared = await prepareAssignedDial(item.item_id);
          if (!current(attempt)) return;
          if (!store().queue?.enabled || !latest.current.canDial) {
            work.current = null;
            store().pause("Lead is ready. Resume when your line is paused.");
            changed();
            return;
          }
          attempt.phone = prepared.phone10;
          attempt.reveal = prepared.revealedAt;
          attempt.at = Date.now();
          if (!await latest.current.dial(prepared.phone10, item.label)) throw new Error("Call request did not reach the dialer.");
          if (current(attempt)) void recordDialTap(item.item_id);
        } catch {
          if (current(attempt)) {
            attempt.failed = true;
            store().pause("Could not start this lead. Check its availability in My Leads before continuing.");
            changed();
          }
        }
      })();
      return;
    }
    if (w.failed || !w.phone) return;
    if (!w.key) {
      if (liveStatus(input.status) && input.key && input.key !== w.previous && input.leadId) {
        if (input.phone !== w.phone) {
          w.failed = true;
          store().pause("A different call arrived. Finish that call and review your assigned queue.");
        } else {
          w.key = input.key; w.lead = input.leadId;
        }
        changed();
      } else if (input.now - w.at > 45_000) {
        w.failed = true;
        store().pause("The call was not confirmed. Review this lead before calling again.");
        changed();
      }
      return;
    }
    if (!w.outcome || input.status !== "paused" || syncing.current || input.now - lastSync.current < 2500) return;
    if (input.now - w.at > 60_000) {
      store().pause("Result not confirmed. Retry result sync before continuing.");
      w.failed = true; changed(); return;
    }
    syncing.current = true; lastSync.current = Date.now();
    const result = w.outcome;
    void finishAssignedDial(w.item, w.reveal!, w.lead!, result.code, result.when, result.note).then(ok => {
      if (!current(w) || !ok) return;
      store().advance(w.item, result.stop);
      work.current = null;
      void qc.invalidateQueries({queryKey:MY_LEADS_QUERY_KEY});
      changed();
    }).catch(() => {
      if (current(w)) { w.failed = true; store().pause("Result could not be verified. Retry result sync."); changed(); }
    }).finally(() => { syncing.current = false; });
  }, [queue, input.status, input.key, input.phone, input.leadId, input.now, input.canDial]);

  const captureOutcome = (key: string | null, code: string, when: Date | undefined, note: string, stop: boolean) => {
    const w = work.current;
    if (!w || w.failed || !key || key !== w.key || !liveStatus(latest.current.status) || latest.current.phone !== w.phone) return false;
    w.outcome = {code, when, note, stop}; w.at = Date.now(); changed();
    return true;
  };
  const retryResult = () => {
    const w = work.current;
    if (!w?.outcome || !w.failed) return;
    w.failed = false; w.at = Date.now(); lastSync.current = 0; changed();
  };
  // An uncertain launch never silently advances or retries. The agent reviews the lead and rebuilds the queue.
  const discard = () => {
    if (!work.current || (work.current.failed && !work.current.outcome)) {
      work.current = null; store().clear(); changed();
    }
  };
  const active = work.current;
  const confirmedItem = active?.key && active.key === input.key && active.phone === input.phone && !active.failed
    ? active.item : null;
  return {queue, confirmedItem, active: !!work.current, failed: !!work.current?.failed, retryable: !!work.current?.failed && !!work.current?.outcome, captureOutcome, retryResult, discard};
}
