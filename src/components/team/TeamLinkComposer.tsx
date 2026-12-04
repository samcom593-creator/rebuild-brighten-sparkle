import { useState } from "react";
import { Copy, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFirstStepLinks } from "@/hooks/useFirstStepLinks";
import { buildFirstStepsText, firstNameOf, firstStepsLinkLines } from "@/lib/firstStepsLinks";
import { smsHref, contactLinkProps } from "@/lib/phone";

export function TeamLinkComposer({ name, phone, onClose }: { name: string; phone: string | null; onClose: () => void }) {
  const query = useFirstStepLinks();
  const [choice, setChoice] = useState("all");
  const [receipt, setReceipt] = useState("");
  const lines = firstStepsLinkLines(query.data);
  const selected = lines.find((line) => line.key === choice);
  const body = selected ? selected.url : buildFirstStepsText(firstNameOf(name), query.data);
  const href = smsHref(phone, body);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Send links</DialogTitle><DialogDescription>Choose what to share with {name}.</DialogDescription></DialogHeader>
      {query.isError ? <div role="alert">Team links could not load. <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></div> :
        !query.data ? <p role="status">Loading links…</p> : <>
          <label className="grid gap-1 text-sm font-medium">Links to share
            <select className="min-h-11 rounded-md border border-input bg-background px-3" value={choice}
              onChange={(event) => { setChoice(event.target.value); setReceipt(""); }}>
              <option value="all">All first steps</option>
              {lines.map((line) => <option key={line.key} value={line.key}>{line.label}</option>)}
            </select>
          </label>
          <textarea readOnly aria-label="Message to share" className="min-h-28 w-full rounded-md border bg-muted/30 p-3 text-sm" value={body} />
          {href?.startsWith("https:") && <p className="text-sm text-muted-foreground">Open Google Voice to paste the selected message.</p>}
          {!href && <p className="text-sm text-muted-foreground">Texting is unavailable for this person. You can copy the links.</p>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={async () => {
              try { await navigator.clipboard.writeText(body); setReceipt("Copied to clipboard."); }
              catch { setReceipt("Select and copy the message above."); }
            }}><Copy className="mr-2 size-4" />Copy {selected ? "link" : "message"}</Button>
            {href && <Button asChild variant="outline"><a href={href} {...contactLinkProps(href)} onClick={() => {
              if (href.startsWith("https:")) {
                void navigator.clipboard?.writeText(body).then(() => setReceipt("Message copied for Google Voice."),
                  () => setReceipt("Select and copy the message above."));
              }
            }}><MessageSquare className="mr-2 size-4" />
              {href.startsWith("https:") ? "Open Google Voice" : "Open text draft"}</a></Button>}
          </div>
          {receipt && <p role="status" className="text-sm">{receipt}</p>}
        </>}
    </DialogContent>
  </Dialog>;
}
