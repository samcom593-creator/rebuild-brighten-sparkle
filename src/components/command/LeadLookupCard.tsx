import { useMemo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clientBirthDate } from "@/components/ClientAge";
import {
  birthDateLabel, dialerStateName, insightChips, leadAge, leadHistoryLine, leadLocalTime, profileFacts, profileNotes,
  type LeadCard,
} from "@/lib/galaxyDialer";
import { formatPhoneDisplay } from "@/lib/phone";

export type LeadLookupHit = { phone10: string; name: string | null; card: LeadCard | null };

/**
 * A lead's card opened from search (public.galaxy_lead_card_lookup), for the lead who calls
 * an agent back on a line where the dialer has no live call to show. Same facts as the call
 * screen's card. No call count, last result or lead age (Sam 12-10, 12-19); only the
 * do-not-call and already-a-client warnings come from the call history.
 */
export function LeadLookupCard({ hit, onClose }: { hit: LeadLookupHit | null; onClose: () => void }) {
  const card = hit?.card ?? null;
  const info = card?.lead ?? null;
  const flag = useMemo(() => (card ? leadHistoryLine(card).flag : null), [card]);
  const chips = useMemo(() => insightChips(card?.profile ?? card?.insight ?? null), [card]);
  const facts = useMemo(() => profileFacts(card?.profile ?? null), [card]);
  const notes = useMemo(() => profileNotes(card?.profile ?? null), [card]);
  const dobIso = clientBirthDate(info?.date_of_birth);
  const fileAge = typeof info?.age === "number" && info.age >= 18 && info.age <= 115 ? info.age : null;
  const age = leadAge(dobIso ?? undefined) ?? fileAge;
  const born = birthDateLabel(dobIso);
  const stateCode = (info?.state ?? "").trim().toUpperCase();
  const place = [(info?.city ?? "").trim(), dialerStateName(stateCode)].filter(Boolean).join(", ");
  const zip = (info?.zip ?? "").trim();
  const street = (info?.address ?? "").trim();
  const theirTime = leadLocalTime(stateCode);
  const name = hit?.name?.trim() || "Name not on file";

  return (
    <Dialog open={!!hit} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">{name}</DialogTitle>
          <DialogDescription className="text-base tabular-nums">{hit ? formatPhoneDisplay(hit.phone10) : ""}</DialogDescription>
        </DialogHeader>
        {flag ? (
          <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
            <b className="mr-2">{flag.kind === "dnc" ? "Do not call" : "Already a client"}</b>{flag.text}
          </p>
        ) : null}
        <dl className="grid grid-cols-2 gap-3 text-sm" aria-label="About this person">
          <div className="rounded-md border p-3"><dt className="text-xs">Age</dt><dd className="text-2xl font-semibold tabular-nums">{age ?? "—"}</dd></div>
          <div className="rounded-md border p-3"><dt className="text-xs">Date of birth</dt><dd className="font-medium">{born ?? "Not on file"}</dd></div>
          {theirTime ? <div className="rounded-md border p-3"><dt className="text-xs">Their time</dt><dd className="font-medium">{theirTime}</dd></div> : null}
          {info?.email ? <div className="col-span-2 rounded-md border p-3"><dt className="text-xs">Email</dt><dd className="break-all font-medium">{info.email}</dd></div> : null}
          {street || place || zip ? (
            <div className="col-span-2 rounded-md border p-3">
              <dt className="text-xs">{street ? "Address" : "Location"}</dt>
              <dd className="font-medium">
                {street || [place, zip].filter(Boolean).join(" ")}
                {street && (place || zip) ? <span className="block text-xs">{[place, zip].filter(Boolean).join(" ")}</span> : null}
              </dd>
            </div>
          ) : null}
        </dl>
        {facts.length || notes.length || chips.length || card?.insight?.summary ? (
          <section aria-label="What we know about them" className="space-y-2 text-sm">
            <h3 className="font-semibold">What we know about them</h3>
            {facts.length ? (
              <dl className="grid grid-cols-2 gap-2">
                {facts.map((f) => <div key={f.label}><dt className="text-xs">{f.label}</dt><dd className="font-medium">{f.value}</dd></div>)}
              </dl>
            ) : null}
            {notes.length
              ? notes.map((n, i) => <p key={`${i}-${n.when}`}>{n.when ? <small className="mr-2 font-medium">{n.when}</small> : null}{n.text}</p>)
              : card?.insight?.summary ? <p>{card.insight.summary}</p> : null}
            {chips.length ? <ul className="flex flex-wrap gap-2">{chips.map((c) => <li key={c} className="rounded-full border px-2 py-0.5 text-xs">{c}</li>)}</ul> : null}
          </section>
        ) : (
          <p className="text-sm">No recorded conversation with this number yet.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
