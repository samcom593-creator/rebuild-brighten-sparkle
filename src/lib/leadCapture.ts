import { openDB } from "idb";
import { cleanEmail, cleanUsPhone } from "@/lib/leadContact";
import { looseSupabase } from "@/lib/looseSupabase";

export type Capture = Record<string, string>;
export const bankNumber = (field: string) => field === "routing" || field === "account";

export function captureProblem(field: string, value: string) {
  const v = value.trim();
  if (!v) return "";
  if (field === "routing" && (!/^\d{9}$/.test(v) || v === "000000000" ||
    [...v].reduce((sum, digit, i) => sum + Number(digit) * [3, 7, 1][i % 3], 0) % 10)) return "Check all 9 routing digits.";
  if (field === "account" && !/^\d{5,17}$/.test(v)) return "Enter 5 to 17 digits.";
  if (field === "draft_day" && !/^([1-9]|1\d|2[0-8])$/.test(v)) return "Use a day from 1 to 28.";
  if (field === "email" && !cleanEmail(v)) return "Check the email address.";
  if (field === "second_phone" && !cleanUsPhone(v)) return "Check the phone number.";
  if (["desired_coverage", "monthly_budget", "pitch_price"].includes(field) && !/^\d{1,9}(\.\d{1,2})?$/.test(v)) return "Enter a dollar amount.";
  return "";
}

// Persist only unsent edits. The device key is non-exportable and scoped to
// the signed-in account. Never use mutation caches, URLs or error telemetry.
const openDrafts = () => openDB("galaxy-call-edits", 1, {
  upgrade(db) { db.createObjectStore("keys"); db.createObjectStore("edits"); },
});
type Edit = { item: string; field: string; value: string; version: string };
type Sealed = { iv: Uint8Array<ArrayBuffer>; cipher: ArrayBuffer; version: string; at: number };
const encoder = new TextEncoder();

async function device(actor: string) {
  const db = await openDrafts();
  const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const tx = db.transaction("keys", "readwrite");
  const stored = await tx.store.get(actor) as CryptoKey | undefined;
  if (!stored) await tx.store.put(fresh, actor);
  await tx.done;
  return { db, key: stored ?? fresh };
}

export const offlineMessage = "Will save when you are back online";
type Notice = { item: string; field: string; status: string; value?: string; client?: string };
type Listener = (notice: Notice) => void;
const queues = new Map<string, ReturnType<typeof createQueue>>();
export function captureQueue(actor: string) {
  let queue = queues.get(actor);
  if (!queue) { queue = createQueue(actor); queues.set(actor, queue); }
  return queue;
}

function createQueue(actor: string) {
  const storage = device(actor);
  const pending = new Map<string, Edit>();
  const listeners = new Set<Listener>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const busy = new Set<string>();
  const id = (item: string, field: string) => [actor, item, field].join("/");
  const emit = (n: Notice) => listeners.forEach(fn => fn(n));
  const notice = (e: Edit, status: string) => emit({ item:e.item, field:e.field, status });
  const schedule = (k: string, delay: number) => {
    clearTimeout(timers.get(k));
    timers.set(k, setTimeout(() => { timers.delete(k); void flush(k); }, delay));
  };
  let writes = Promise.resolve();
  function persist(k: string, edit: Edit) {
    writes = writes.then(async () => {
      if (pending.get(k) !== edit) return;
      const { db, key } = await storage;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt({ name:"AES-GCM", iv, additionalData:encoder.encode(k) }, key, encoder.encode(JSON.stringify(edit)));
      if (pending.get(k) === edit) await db.put("edits", { iv, cipher, version:edit.version, at:Date.now() }, k);
    }).catch(() => notice(edit, "Keep this page open. Device storage unavailable."));
  }
  async function remove(k: string, e: Edit) {
    const { db } = await storage;
    const tx = db.transaction("edits", "readwrite");
    if ((await tx.store.get(k))?.version === e.version) await tx.store.delete(k);
    await tx.done;
  }
  async function flush(k: string) {
    const e = pending.get(k);
    if (!e || busy.has(k)) return;
    const problem = captureProblem(e.field, e.value);
    if (problem) { notice(e, problem); return; }
    if (!navigator.onLine) { notice(e, offlineMessage); return; }
    busy.add(k);
    try {
      // Do not let a fast response leave the previous revision on disk.
      await writes;
      if (pending.get(k) !== e) return;
      const { data, error } = await looseSupabase.rpc<{ok:boolean; client_id:string}>("my_lead_capture_save", {
        p_item:e.item, p_actor:actor, p_field:e.field, p_value:e.value,
      });
      if (pending.get(k) !== e) return;
      const code = (error as { code?: string } | null)?.code;
      if (code === "42501" || code === "23514" || code === "22023" || code === "P0001") {
        notice(e, code === "42501" ? "Access changed. Refresh your leads." : "Not saved. Check this field and the client record.");
        if (code === "42501") pending.delete(k);
        return;
      }
      if (error || !data?.ok) throw new Error("Save unconfirmed");
      pending.delete(k);
      emit({ item:e.item, field:e.field, status:"Saved", client:data.client_id,
        value:bankNumber(e.field) ? e.value.slice(-4) : e.value });
      await remove(k,e);
    } catch {
      if (pending.get(k) === e) { notice(e, offlineMessage); schedule(k, 5000); }
      else if (!pending.has(k)) notice(e, "Check device storage.");
    } finally {
      busy.delete(k);
      if (pending.has(k) && pending.get(k) !== e) schedule(k, 0);
    }
  }
  const retry = () => pending.forEach((_, k) => schedule(k, 0));
  const ready = storage.then(async ({ db, key }) => {
    const keys = await db.getAllKeys("edits");
    for (const k of keys) {
      if (typeof k !== "string" || !k.startsWith(actor + "/")) continue;
      const row: Sealed = await db.get("edits", k);
      if (!row) continue;
      if (row.at < Date.now() - 14 * 86400000) { await db.delete("edits", k); continue; }
      const bytes = await crypto.subtle.decrypt({ name:"AES-GCM", iv:row.iv, additionalData:encoder.encode(k) }, key, row.cipher);
      const edit: Edit = JSON.parse(new TextDecoder().decode(bytes));
      if (!pending.has(k)) { pending.set(k, edit); schedule(k, 300); }
    }
    return true;
  }).catch(() => false);
  window.addEventListener("online", retry);
  window.addEventListener("pagehide", retry);
  return {
    ready,
    subscribe(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    drafts(item: string) { return [...pending.values()].filter(e => e.item === item); },
    change(item: string, field: string, value: string) {
      const k = id(item,field);
      const edit = {item,field,value,version:crypto.randomUUID()};
      pending.set(k,edit);
      persist(k,edit);
      notice(edit, navigator.onLine ? "Saving…" : offlineMessage);
      schedule(k,650);
    },
    blur(item: string, field: string) { schedule(id(item,field),0); },
  };
}
