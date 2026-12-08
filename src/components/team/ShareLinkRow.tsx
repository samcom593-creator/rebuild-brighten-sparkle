import { ClipboardCopy, Mail, MessageSquare, Send, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * Every link gets the same five ways out (Sam, 2026-12-08: "easier than ever to send links on every single
 * link"): copy, text, email, WhatsApp, and the phone's own share sheet when it has one. The message carries
 * the link; the agent can edit it in the app that opens.
 */
export function ShareLinkRow({ url, what, message, className }: { url: string; what: string; message: string; className?: string }) {
  const text = `${message} ${url}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toast.success(`${what.charAt(0).toUpperCase()}${what.slice(1)} copied.`); }
    catch { toast.error("Could not copy. Select and copy it by hand."); }
  };
  const share = async () => {
    try { await navigator.share({ title: what, text: message, url }); }
    catch { /* the person closed the sheet */ } // empty-catch-allow:share-sheet-dismissed-by-person
  };
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <div className={className ?? "flex flex-wrap gap-2"} role="group" aria-label={`Send ${what}`}>
      <Button type="button" variant="outline" className="h-10" aria-label={`Copy ${what}`} onClick={() => void copy()}><ClipboardCopy className="mr-1 h-4 w-4" aria-hidden /> Copy</Button>
      {/* contact-scheme-allow: the agent opens their OWN messaging app to pick a recipient; there is no number to route through phoneHref */}
      <Button asChild type="button" variant="outline" className="h-10"><a href={`sms:?&body=${encodeURIComponent(text)}`}><MessageSquare className="mr-1 h-4 w-4" aria-hidden /> Text</a></Button>
      <Button asChild type="button" variant="outline" className="h-10"><a href={`mailto:?subject=${encodeURIComponent(what)}&body=${encodeURIComponent(text)}`}><Mail className="mr-1 h-4 w-4" aria-hidden /> Email</a></Button>
      <Button asChild type="button" variant="outline" className="h-10"><a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><Send className="mr-1 h-4 w-4" aria-hidden /> WhatsApp</a></Button>
      {canShare && <Button type="button" variant="outline" className="h-10" onClick={() => void share()}><Share2 className="mr-1 h-4 w-4" aria-hidden /> Share</Button>}
    </div>
  );
}
