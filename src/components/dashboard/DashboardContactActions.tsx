import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import { Check, CircleCheckBig, FileSignature, Instagram, Link2, MessageSquare, Phone, PhoneCall, UserX } from "lucide-react";
import { isOnTrack, useSaveDashboardContact, type useDashboardContacts, type ContactCard } from "@/hooks/useDashboardContacts";
import { businessDateKey } from "@/lib/businessClock";
import { instagramProfileLink } from "@/lib/instagram";
import { errorMessage } from "@/lib/queryState";
import { contactLinkProps, phoneHref, smsHref } from "@/lib/phone";

const TeamCallLog = lazy(() => import("./TeamCallLog"));

const actionStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted disabled:opacity-60";
const phoneStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-semibold transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/60 hover:bg-primary/10 active:scale-95";
const onTrackStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-success/50 px-3 text-sm font-semibold text-success transition-all duration-200 hover:-translate-y-0.5 hover:bg-success/10 active:scale-95 disabled:opacity-60";
const LOGIN_URL = "https://galaxyfinancial.org/login";
const CONTRACTING_URL = "https://mgnagenthub.com/dashboard";

export function dialable(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  return null;
}
export function comeBackText(name: string): string {
  const first = name.trim().split(/\s+/)[0] || "there";
  return `Hey ${first}, it's Sam from Galaxy. Here's your login: ${LOGIN_URL} Let's get your next deal on the board this week.`;
}
export function contractingText(name: string): string {
  const first = name.trim().split(/\s+/)[0] || "there";
  return `Hey ${first}, it's Sam from Galaxy. Finish your contracting here so you can start writing: ${CONTRACTING_URL}`;
}

export function DashboardContactActions({ viewer, card, today }: {
  viewer?: string; card: ContactCard; today: string;
}) {
  const [logging, setLogging] = useState(false);
  const save = useSaveDashboardContact(viewer, card.agent_id);
  const instagram = instagramProfileLink(card.instagram);
  const day = card.talked_at ? businessDateKey(Date.parse(card.talked_at)) : null;
  const talkedToday = day === today;
  const phone = dialable(card.phone);
  const notReturning = Boolean(card.not_returning_at);
  const onTrack = isOnTrack(card);
  if (notReturning) {
    return <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border/70 pt-1.5 animate-in fade-in slide-in-from-left-2 duration-300">
      <span className="inline-flex min-h-11 items-center gap-1.5 px-2 text-sm text-muted-foreground"><UserX className="size-4" aria-hidden />Not coming back</span>
      <button type="button" className={actionStyle} disabled={save.isPending} onClick={() => save.mutate("returning")}>Undo</button>
      {save.isError && <p role="alert" className="px-2 text-sm text-destructive">{errorMessage(save.error)}</p>}
    </div>;
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border/70 pt-1.5 animate-in fade-in slide-in-from-bottom-1 duration-300">
    {phone && <>
      <a className={phoneStyle} href={phoneHref(phone) ?? undefined} {...contactLinkProps(phoneHref(phone))} aria-label={`Call ${card.name}`}><Phone className="size-4" aria-hidden />Call</a>
      <a className={phoneStyle} href={smsHref(phone) ?? undefined} {...contactLinkProps(smsHref(phone))} aria-label={`Text ${card.name}`}><MessageSquare className="size-4" aria-hidden />Text</a>
      <a className={phoneStyle} href={smsHref(phone, comeBackText(card.name)) ?? undefined} {...contactLinkProps(smsHref(phone, comeBackText(card.name)))} aria-label={`Text ${card.name} their login link`}><Link2 className="size-4" aria-hidden />Send link</a>
      <a className={phoneStyle} href={smsHref(phone, contractingText(card.name)) ?? undefined} {...contactLinkProps(smsHref(phone, contractingText(card.name)))} aria-label={`Text ${card.name} the contracting link`}><FileSignature className="size-4" aria-hidden />Contracting link</a>
    </>}
    {instagram && <a href={instagram.href} target="_blank" rel="noopener noreferrer"
      aria-label={`Open @${instagram.handle} on Instagram`} title={`Open @${instagram.handle} on Instagram`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-pink-400 hover:bg-pink-500/10 hover:underline">
      <Instagram className="size-4" aria-hidden />@{instagram.handle}
    </a>}
    {onTrack ? <span className="inline-flex items-center gap-1 animate-in fade-in zoom-in-95 duration-200">
      <span className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-success/15 px-3 text-sm font-semibold text-success">
        <CircleCheckBig className="size-4" aria-hidden />On track
      </span>
      <button type="button" className={actionStyle + " text-muted-foreground"} disabled={save.isPending}
        aria-label={`Undo on track for ${card.name}`} onClick={() => save.mutate("off_track")}>Undo</button>
    </span> : <button type="button" className={onTrackStyle} disabled={save.isPending}
      aria-label={`Mark ${card.name} on track`} onClick={() => {
        // The row can drop out of the first three once it moves down, so Undo also lives in the toast.
        // mutateAsync resolves even if this row unmounts; the error itself shows under the row.
        save.mutateAsync("on_track")
          .then(() => toast.success(`${card.name} is on track`, { action: { label: "Undo", onClick: () => save.mutate("off_track") } }))
          // empty-catch-allow:save.isError renders the failure under this row (role=alert)
          .catch(() => undefined);
      }}>
      <CircleCheckBig className="size-4" aria-hidden />On track
    </button>}
    <button className={actionStyle} type="button" disabled={save.isPending || talkedToday}
      onClick={() => save.mutate("talked")}>
      <Check className="size-4" aria-hidden />{talkedToday ? "Talked today" : "Mark talked"}
    </button>
    <button type="button" className={actionStyle} onClick={() => setLogging(true)}>
      <PhoneCall className="size-4" aria-hidden />Log call
    </button>
    <button type="button" className={actionStyle + " text-muted-foreground"} disabled={save.isPending}
      onClick={() => save.mutate("not_returning")}>
      <UserX className="size-4" aria-hidden />Not coming back
    </button>
    {logging && <Suspense fallback={<span role="status" className="text-sm">Opening call log…</span>}>
      <TeamCallLog agentId={card.agent_id} name={card.name} viewer={viewer} onClose={() => setLogging(false)} />
    </Suspense>}
    {day && !talkedToday && <p className="px-2 text-xs text-muted-foreground">Last talked {day}</p>}
    {save.isError && <p role="alert" className="px-2 text-sm text-destructive">{errorMessage(save.error)}</p>}
  </div>;
}

export function ContactRow({ query, viewer, id, today }: {
  query: ReturnType<typeof useDashboardContacts>; viewer: string; id: string; today: string;
}) {
  const card = query.data?.[id];
  if (card) return <DashboardContactActions viewer={viewer} card={card} today={today} />;
  if (query.isError) return <p className="text-sm text-muted-foreground">Contact history unavailable. <button className="min-h-11 underline" onClick={() => void query.refetch()}>Retry</button></p>;
  return <p className="text-sm text-muted-foreground">{query.isPending ? "Loading contact history…" : "Contact tracking unavailable."}</p>;
}
