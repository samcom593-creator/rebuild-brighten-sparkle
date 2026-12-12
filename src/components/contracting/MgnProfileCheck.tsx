import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { contractingDownlines, type BoardRow } from "@/lib/contractingDownlines";

export default function MgnProfileCheck({ row, onClose, onSaved }: { row: BoardRow; onClose: () => void; onSaved: () => void }) {
  const [url, setUrl] = useState(row.hub_id ? `https://mgnagenthub.com/agents/${row.hub_id}` : "");
  const [status, setStatus] = useState(row.hub_status ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const id = /^https:\/\/mgnagenthub\.com\/agents\/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\/?$/i.exec(url.trim())?.[1];
    if (!id || !status || !row.agent_id) { setError("Enter the Agent 360 profile URL and choose the status shown in MGN."); return; }
    setBusy(true);
    try {
      const r = await contractingDownlines.confirmHub(row.agent_id, id, status);
      if (!r.data?.ok) { setError(r.error ?? "Verification did not save."); return; }
      onSaved();
    } catch { setError("The check could not be saved. Try again."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent><DialogHeader><DialogTitle>Verify {row.display_name} in MGN</DialogTitle>
      <DialogDescription>Open Agent 360 and match the person’s email or NPN to their Galaxy record. If they differ, confirm the identity with the agent before saving.</DialogDescription>
    </DialogHeader><form className="space-y-4" onSubmit={save}>
      <div><Label htmlFor="hub-url">MGN Agent 360 profile URL</Label><Input id="hub-url" type="url" required value={url} onChange={e => setUrl(e.target.value)} /></div>
      <div><Label htmlFor="hub-status">Status shown in MGN</Label><select className="block h-11 w-full rounded-md border bg-background px-2" id="hub-status" required value={status} onChange={e=>setStatus(e.target.value)}>
        <option value="">Choose status</option><option value="approved">Approved</option><option value="pending">Pending approval</option><option value="inactive">Inactive</option>
      </select></div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button disabled={busy} type="submit">{busy ? "Saving…" : "Confirm profile match"}</Button>
    </form></DialogContent></Dialog>;
}
