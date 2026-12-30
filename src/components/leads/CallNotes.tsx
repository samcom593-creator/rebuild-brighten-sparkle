import type { CardNotes, DisplayRow } from "@/hooks/useCallNotes";
import type { Capture } from "@/lib/leadCapture";

export function CallNotes({lead, saved, draft}: {lead:DisplayRow; saved?:CardNotes; draft?:Capture}) {
  const info:CardNotes|undefined = draft ?? (lead.attrs?.contact_locked === false ? saved : undefined);
  const last = String(info?.account_last ?? "").slice(-4);
  const quote = [info?.pitch_carrier,info?.pitch_price != null && info.pitch_price !== "" ? "$"+info.pitch_price : ""].filter(Boolean).join(" ");
  const facts = [
    (lead.email || draft?.email || saved?.email_on_file) && "Email on file",
    quote && "Quote "+quote,
    info?.monthly_budget != null && info.monthly_budget !== "" && "Budget $"+info.monthly_budget,
    info?.beneficiary && "Beneficiary "+info.beneficiary,
    last ? "Bank •••• "+last : (draft?.bank_name || saved?.bank_on_file || lead.attrs?.bank_on_file) && "Bank on file",
  ].filter(Boolean);
  if (!facts.length && !info?.communication_notes) return null;
  return <div className="space-y-0.5 break-words text-sm" data-sentry-block>
    {facts.length > 0 && <p>{facts.join(" · ")}</p>}
    {info?.communication_notes && <p className="line-clamp-2 text-muted-foreground">{info.communication_notes}</p>}
  </div>;
}
