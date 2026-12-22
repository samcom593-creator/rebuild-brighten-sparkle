import { create } from "zustand";

export type AssignedDialItem = { item_id: string; label: string };
export type AssignedDialQueue = { userId: string; items: AssignedDialItem[]; total: number; enabled: boolean; message: string | null; serial: number };
let serial = 0;
// This is a tab-local queue. No export to a shared dialer list. Only the server can reveal a number.
export const useAssignedDialQueue = create<{
  queue: AssignedDialQueue | null;
  load: (userId: string, items: AssignedDialItem[]) => void;
  pause: (message?: string) => void;
  resume: () => void;
  advance: (itemId: string, stop?: boolean) => void;
  clear: () => void;
}>((set) => ({
  queue: null,
  load: (userId, source) => {
    const items = [...new Map(source.map(item => [item.item_id, item])).values()];
    if (items.length) set({ queue: { userId, items, total: items.length, enabled: true, message: null, serial: ++serial } });
  },
  pause: (message) => set(s => s.queue ? {queue:{...s.queue, enabled:false, message:message ?? null}} : s),
  resume: () => set(s => s.queue ? {queue:{...s.queue, enabled:true, message:null}} : s),
  advance: (itemId, stop) => set(s => {
    const q = s.queue;
    if (!q || q.items[0]?.item_id !== itemId) return s;
    return {queue:{...q, items:q.items.slice(1), enabled:!stop && q.enabled, message:null}};
  }),
  clear: () => set({queue:null}),
}));

// Prevent an old caller's queued work from running after handover or sign-out.
export const assignedQueueFor = (queue: AssignedDialQueue | null, userId?:string|null) => queue && queue.userId === userId ? queue : null;
