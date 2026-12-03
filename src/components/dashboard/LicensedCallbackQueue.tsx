import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BellRing, Phone } from "lucide-react";
import { looseSupabase } from "@/lib/looseSupabase";
import { formatPhoneDisplay, normalizePhoneForDial, phoneHref, contactLinkProps } from "@/lib/phone";

export type Callback = {
  id: string; person: string; detail?: string | null; source: string; source_url: string; phone: string | null;
  reported_at: string; registry_verified: boolean; appointment_at: string | null;
};
const sourceHosts = new Set(["www.instagram.com", "www.tiktok.com", "www.youtube.com", "www.snapchat.com", "galaxyfinancial.org"]);
function sourceLink(value: string) {
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && sourceHosts.has(url.hostname) ? url.href : null; }
  catch { return null; }
}
function appointment(row: Callback) { return row.appointment_at && Date.parse(row.appointment_at) > Date.now() ? row.appointment_at : null; }
function rank(row: Callback) {
  if (appointment(row)) return 3;
  if (!normalizePhoneForDial(row.phone)) return 2;
  return row.source === "Application" ? 1 : 0;
}
export function compareCallbacks(a: Callback, b: Callback) {
  return rank(a) - rank(b) || Number(b.registry_verified) - Number(a.registry_verified)
    || (a.reported_at ?? "9999").localeCompare(b.reported_at ?? "9999") || a.person.localeCompare(b.person);
}
export function LicensedCallbackQueue({ callbacks }: { callbacks: Callback[] }) {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  async function record(row: Callback) {
    setSaving(row.id); setError(""); setReceipt("");
    try {
      const { data, error } = await looseSupabase.rpc<string>("record_owner_recruit_call", { p_id: row.id });
      if (error || typeof data !== "string" || !Number.isFinite(Date.parse(data))) throw new Error("Call receipt missing");
      setReceipt(`Call recorded for ${row.person}.`);
      await client.invalidateQueries({ queryKey: ["owner-priority"] });
    } catch { setError(`Couldn’t confirm the call for ${row.person}. Check the list and try again.`); }
    finally { setSaving(null); }
  }
  const rows = callbacks;
  return <section id="licensed-callbacks" aria-labelledby="callback-heading" className="rounded-xl border border-primary/40 bg-card p-4 sm:p-5">
    <div className="flex items-center gap-2"><BellRing aria-hidden className="size-5 text-primary" /><h2 id="callback-heading" className="text-lg font-bold">Licensed recruit callbacks</h2></div>
    {error && <p role="alert">{error}</p>}{receipt && <p role="status">{receipt}</p>}
    {!rows.length && <p className="text-sm text-muted-foreground">No open licensed callbacks in the Priority inbox.</p>}
    {rows.length > 0 && <><p className="mt-1 text-sm text-muted-foreground">{rows.length} waiting for a recorded call</p>
      <ul className="divide-y">{(expanded ? rows : rows.slice(0, 3)).map(row => {
        const phone = normalizePhoneForDial(row.phone); const dial = phoneHref(phone); const url = sourceLink(row.source_url); const when = appointment(row);
        return <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
          <div className="min-w-0"><strong className="break-words">{row.person}</strong>
            <p className="text-sm text-muted-foreground">{row.source} · {row.registry_verified ? "Registry verified" : "License self-reported"}</p>
            {when && <p className="text-sm">Booked {new Date(when).toLocaleString("en-US", { timeZone: "America/Phoenix", dateStyle: "short", timeStyle: "short" })} Arizona</p>}
            {row.detail && <p className="max-w-prose break-words text-sm">{row.detail}</p>}
            {url && <a href={url} className="inline-flex min-h-10 items-center text-sm underline">{row.source === "Application" ? "Open licensed inbox" : `Open ${row.source}`}</a>}
          </div><div className="flex flex-wrap items-center gap-3">
            {phone && dial ? <a className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3 font-semibold text-primary-foreground" href={dial} {...contactLinkProps(dial)}><Phone aria-hidden className="size-4" />{formatPhoneDisplay(phone)}</a> : <span className="text-sm text-muted-foreground">Callback number needed</span>}
            <button type="button" className="min-h-11 rounded-md border px-3 text-sm" aria-label={`Mark ${row.person} as called`} disabled={saving !== null} onClick={() => void record(row)}>{saving === row.id ? "Saving…" : "I called"}</button>
          </div></li>;
      })}</ul>{rows.length > 3 && <button className="min-h-11 text-sm font-semibold underline" onClick={() => setExpanded(!expanded)}>{expanded ? "Show top three" : `Show all ${rows.length}`}</button>}</>}
  </section>;
}
