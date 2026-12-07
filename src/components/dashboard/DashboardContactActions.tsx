import { lazy, Suspense, useState } from "react";
import { Check, Instagram, PhoneCall } from "lucide-react";
import { useSaveDashboardContact, type useDashboardContacts, type ContactCard } from "@/hooks/useDashboardContacts";
import { businessDateKey } from "@/lib/businessClock";
import { instagramProfileLink } from "@/lib/instagram";
import { errorMessage } from "@/lib/queryState";

const TeamCallLog = lazy(() => import("./TeamCallLog"));

const actionStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted disabled:opacity-60";

export function DashboardContactActions({ viewer, card, today }: {
  viewer?: string; card: ContactCard; today: string;
}) {
  const [logging, setLogging] = useState(false);
  const save = useSaveDashboardContact(viewer, card.agent_id);
  const instagram = instagramProfileLink(card.instagram);
  const day = card.talked_at ? businessDateKey(Date.parse(card.talked_at)) : null;
  const talkedToday = day === today;
  return <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border/70 pt-1.5">
    {instagram && <a href={instagram.href} target="_blank" rel="noopener noreferrer"
      aria-label={`Open @${instagram.handle} on Instagram`} title={`Open @${instagram.handle} on Instagram`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-pink-400 hover:bg-pink-500/10 hover:underline">
      <Instagram className="size-4" aria-hidden />@{instagram.handle}
    </a>}
    <button className={actionStyle} type="button" disabled={save.isPending || talkedToday}
      onClick={() => save.mutate("talked")}>
      <Check className="size-4" aria-hidden />{talkedToday ? "Talked today" : "Mark talked"}
    </button>
    <button type="button" className={actionStyle} onClick={() => setLogging(true)}>
      <PhoneCall className="size-4" aria-hidden />Log call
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
