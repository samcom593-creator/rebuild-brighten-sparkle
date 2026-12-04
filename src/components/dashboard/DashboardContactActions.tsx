import { Check } from "lucide-react";
import { useSaveDashboardContact, type useDashboardContacts, type ContactCard } from "@/hooks/useDashboardContacts";
import { businessDateKey } from "@/lib/businessClock";
import { errorMessage } from "@/lib/queryState";

const actionStyle = "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted disabled:opacity-60";

export function DashboardContactActions({ viewer, card, today }: {
  viewer?: string; card: ContactCard; today: string;
}) {
  const save = useSaveDashboardContact(viewer, card.agent_id);
  const day = card.talked_at ? businessDateKey(Date.parse(card.talked_at)) : null;
  const talkedToday = day === today;
  return <div className="min-w-0 border-t border-border/70 pt-1.5">
    <button className={actionStyle} type="button" disabled={save.isPending || talkedToday}
      onClick={() => save.mutate("talked")}>
      <Check className="size-4" aria-hidden />{talkedToday ? "Talked today" : "Mark talked"}
    </button>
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
