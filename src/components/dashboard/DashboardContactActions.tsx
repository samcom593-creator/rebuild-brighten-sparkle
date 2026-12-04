import { lazy, Suspense, useState } from "react";
import { Check, Flag, Link2, Phone } from "lucide-react";
import { useSaveDashboardContact, type useDashboardContacts, type ContactCard } from "@/hooks/useDashboardContacts";
import { TeamRecordingLink } from "@/components/team/TeamRecordingLink";
import { businessDateKey } from "@/lib/businessClock";
import { contactLinkProps, formatPhoneDisplay, normalizePhoneForDial, phoneHref } from "@/lib/phone";
import { errorMessage } from "@/lib/queryState";

const LinkComposer = lazy(() => import("@/components/team/TeamLinkComposer").then((m) => ({ default: m.TeamLinkComposer })));
const actionStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted disabled:opacity-60";

export function ContactPhone({ card, name }: { card?: ContactCard; name: string }) {
  if (!card) return null;
  const number = normalizePhoneForDial(card.phone);
  const dialer = phoneHref(number);
  if (!number || card.contact_block) return <span className="mt-1 block text-sm text-muted-foreground">
    {card.contact_block ?? "No dialable number on file"}
  </span>;
  // The number opens the requested native phone app. Desktop users also get their configured web dialer beside it.
  return <div className="flex flex-wrap items-center gap-x-3">
    {/* contact-scheme-allow: Explicit native phone action paired with the desktop Google Voice fallback below. */}
    <a href={`tel:${number}`} aria-label={`Call ${name} at ${formatPhoneDisplay(number)}`}
      className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-primary hover:underline">
      <Phone className="size-4" aria-hidden />{formatPhoneDisplay(number)}
    </a>
    {dialer?.startsWith("https:") && <a href={dialer} {...contactLinkProps(dialer)}
      className="inline-flex min-h-11 items-center text-xs font-medium text-muted-foreground hover:underline">Google Voice</a>}
  </div>;
}

export function DashboardContactActions({ viewer, card, name, today }: {
  viewer?: string; card: ContactCard; name: string; today: string;
}) {
  const [share, setShare] = useState(false);
  const save = useSaveDashboardContact(viewer, card.agent_id);
  const number = normalizePhoneForDial(card.phone);
  const day = card.talked_at ? businessDateKey(Date.parse(card.talked_at)) : null;
  const talkedToday = day === today;
  return <div className="min-w-0 border-t border-border/70 pt-1.5">
    <div className="grid grid-cols-2 items-center gap-x-1 sm:flex sm:flex-wrap sm:gap-x-3">
      <button className={actionStyle} type="button" disabled={!!card.contact_block} onClick={() => setShare(true)}>
        <Link2 className="size-4" aria-hidden />Send links
      </button>
      <button className={actionStyle} type="button" disabled={save.isPending || talkedToday}
        onClick={() => save.mutate("talked")}><Check className="size-4" aria-hidden />{talkedToday ? "Talked today" : "Mark talked"}</button>
      <button className={actionStyle + (card.high_risk ? " bg-warning/10 text-warning" : "")} type="button" aria-label="High drop-off risk" aria-pressed={card.high_risk} disabled={save.isPending}
        onClick={() => save.mutate(card.high_risk ? "clear" : "flag")}>
        <Flag className={card.high_risk ? "size-4 fill-current text-warning" : "size-4"} aria-hidden /><span className="sm:hidden">High risk</span><span className="hidden sm:inline">High drop-off risk</span>
      </button>
      {!card.contact_block && <TeamRecordingLink agentId={card.agent_id} compact />}
    </div>
    {day && !talkedToday && <p className="px-2 text-xs text-muted-foreground">Last talked {day}</p>}
    {save.isError && <p role="alert" className="px-2 text-sm text-destructive">{errorMessage(save.error)}</p>}
    {share && <Suspense fallback={<p role="status">Opening links…</p>}><LinkComposer name={name}
      phone={card.sms_allowed ? number : null} onClose={() => setShare(false)} /></Suspense>}
  </div>;
}

export function ContactRow({ query, viewer, id, name, today }: {
  query: ReturnType<typeof useDashboardContacts>; viewer: string; id: string; name: string; today: string;
}) {
  const card = query.data?.[id];
  if (card) return <DashboardContactActions viewer={viewer} card={card} name={name} today={today} />;
  if (query.isError) return <p className="text-sm text-muted-foreground">Contact details unavailable. <button className="min-h-11 underline" onClick={() => void query.refetch()}>Retry contacts</button></p>;
  return <p className="text-sm text-muted-foreground">{query.isPending ? "Loading contact details…" : "Contact actions unavailable for this person."}</p>;
}
