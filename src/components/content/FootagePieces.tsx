// "Ready from your footage": the planner's proposals from Sam's gallery. Each one names the shoot day and the real
// files, and either starts a new plan or goes on an idea that is already waiting for footage.
import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dayLabel, fileName, lengthLabel, type FootagePiece } from "@/lib/gallery";

export interface OpenIdea { id: string; title: string; long: boolean }

export function FootagePieces({ pieces, ideas, busyKey, onUse }: {
  pieces: readonly FootagePiece[]; ideas: readonly OpenIdea[];
  /** The piece being saved. Every button waits, so a double tap cannot save twice. */
  busyKey: string | null;
  onUse: (piece: FootagePiece, ideaId: string | null) => void;
}) {
  const [target, setTarget] = useState<Record<string, string>>({});
  if (pieces.length === 0) return null;
  return (
    <section aria-label="Ready from your footage" className="mb-5">
      <h2 className="text-[16px] font-bold text-foreground">Ready from your footage</h2>
      <p className="mb-2 text-[13px] text-muted-foreground">Clips you already shot that no plan uses yet. Add one as a new plan, or put it on an idea you have.</p>
      <ul className="space-y-2">
        {pieces.map((p) => {
          const open = ideas.filter((i) => i.long === (p.format === "long"));
          const picked = open.some((i) => i.id === target[p.key]) ? target[p.key] : "";
          return (
            <li key={p.key} className="rounded-xl border border-border/60 bg-card p-3">
              <p className="text-[16px] font-bold leading-snug">{p.format === "long" ? "Long-form" : "Short"} · {dayLabel(p.day)}</p>
              <p className="mt-1 break-words text-[13px] text-muted-foreground">
                {p.clips.length} {p.clips.length === 1 ? "clip" : "clips"}, {lengthLabel(p.seconds)}: {p.clips.slice(0, 3).map(fileName).join(", ")}{p.clips.length > 3 ? ` and ${p.clips.length - 3} more` : ""}
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]">
                <select className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-[16px]" aria-label={`Plan for ${p.title}`} value={picked} onChange={(e) => setTarget((t) => ({ ...t, [p.key]: e.target.value }))}>
                  <option value="">New plan</option>
                  {open.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
                </select>
                <Button variant="outline" className="h-11" disabled={busyKey !== null} onClick={() => onUse(p, picked || null)} aria-label={`Use this footage: ${p.title}`}>
                  {busyKey === p.key ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />} Use this footage
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
