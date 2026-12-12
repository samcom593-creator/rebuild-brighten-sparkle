import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Loader2, Lock, Trophy } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type Status = { ok: boolean; error?: string; name?: string | null; total_ap?: number; threshold?: number; unlocked?: boolean; remaining?: number; members?: number; is_manager?: boolean };

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/**
 * A manager's hierarchy that has written $50,000 names itself (Sam, 2026-12-08: "make it easier for people to
 * craft their hierarchies after someone in their team has done $50K"). The name becomes the sub-agency label
 * on every contracting request under them. Below the line the card is a progress meter, so the climb is visible.
 */
export function TeamNameCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["team-name-status"], staleTime: 60_000, queryFn: async () => {
    const { data, error } = await supabase.rpc("my_team_name_status");
    if (error) throw error;
    return data as Status;
  } });
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const s = q.data;
  if (q.isLoading || !s?.ok || !s.is_manager) return null;
  const total = s.total_ap ?? 0; const threshold = s.threshold ?? 50000;
  const pct = Math.min(100, Math.round((total / threshold) * 100));
  const value = draft ?? s.name ?? "";
  const save = async () => {
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("set_my_team_name", { p_name: value.trim() });
      const r = (data ?? null) as Status | null;
      if (error || !r?.ok) { toast.error(r?.error ?? error?.message ?? "Not saved."); return; }
      toast.success(r.name ? `Your team is now "${r.name}". Every contracting request under you carries it.` : "Team name cleared.");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["team-name-status"] });
      void qc.invalidateQueries({ queryKey: ["contracting-actor"] });
    } finally { setSaving(false); }
  };
  return (
    <section aria-labelledby="team-name-heading" className={cn("rounded-xl border p-4", s.unlocked ? "border-primary/50 bg-primary/5" : "border-border bg-card")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="team-name-heading" className="flex items-center gap-2 text-base font-semibold">
            {s.unlocked ? <Crown className="h-5 w-5 text-primary" aria-hidden /> : <Lock className="h-5 w-5 text-muted-foreground" aria-hidden />}
            {s.unlocked ? (s.name ? `Team ${s.name}` : "Name your team") : "Name your team at $50,000"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {s.unlocked
              ? "Your hierarchy earned its own name. It rides on every contracting request under you."
              : `Your hierarchy has written ${money(total)} of ${money(threshold)}. ${money(s.remaining ?? threshold - total)} to go and the team gets its own name on the sheet.`}
          </p>
        </div>
        <p className="text-right text-sm tabular-nums"><span className="block text-2xl font-semibold">{money(total)}</span><span className="text-muted-foreground">{s.members ?? 0} in your hierarchy</span></p>
      </div>
      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress to naming your team">
        <div className={cn("h-full rounded-full motion-safe:transition-[width] motion-safe:duration-700", s.unlocked ? "bg-primary" : "bg-primary/70")} style={{ width: `${pct}%` }} />
      </div>
      {s.unlocked && (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="min-w-[14rem] flex-1 space-y-1">
            <Label htmlFor="team-name" className="text-xs">Team name (2 to 40 characters)</Label>
            <Input id="team-name" className="h-11" maxLength={40} placeholder="e.g. Kebbeh Elite" value={value} onChange={(e) => setDraft(e.target.value)} />
          </div>
          <Button type="submit" className="h-11" disabled={saving || draft === null || draft.trim() === (s.name ?? "")}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <><Trophy className="mr-1 h-4 w-4" aria-hidden /> Save team name</>}
          </Button>
        </form>
      )}
    </section>
  );
}
