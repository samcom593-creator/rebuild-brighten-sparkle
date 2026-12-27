import { useRef, useState } from "react";
import { Plus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { MAX_REFERRALS, unfinishedReferrals, validReferrals, type ReferralRow } from "@/lib/dealReferrals";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const db = supabase as unknown as { rpc: Rpc };

/**
 * "Who else should we help?" (Sam, 2026-12-23: referrals were 2 of 170 deals). Shown on the receipt right after a deal
 * posts, while the client is usually still on the line. Optional, and it can never block or undo the deal: the names go
 * to the agent's own pipeline through deal_add_referrals, to be called by hand.
 */
type Slot = ReferralRow & { id: number };

export function DealReferralRows({ dealId }: { dealId: string }) {
  const nextId = useRef(1);
  const blank = (): Slot => ({ id: nextId.current++, first_name: "", phone: "" });
  const [rows, setRows] = useState<Slot[]>(() => [{ id: 0, first_name: "", phone: "" }]);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = validReferrals(rows);
  const unfinished = unfinishedReferrals(rows);

  const change = (index: number, patch: Partial<ReferralRow>) => {
    setNote(null);
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const save = async () => {
    if (ready.length === 0 || saving) return;
    setSaving(true);
    try {
      const { data, error } = await db.rpc("deal_add_referrals", { p_deal_id: dealId, p_people: ready });
      const result = data as { ok?: boolean; added?: number; skipped?: number } | null;
      if (error || result?.ok !== true) {
        setNote({ ok: false, text: "Referrals were not saved. Add them in your pipeline." });
        return;
      }
      const added = result.added ?? 0;
      setNote({
        ok: true,
        text: added > 0 ? `${added} saved to your pipeline.` : "Already in your pipeline or on the do-not-call list. Nothing added.",
      });
      if (added > 0) setRows(unfinished.length > 0 ? unfinished : [blank()]);
    } catch {
      setNote({ ok: false, text: "Referrals were not saved. Add them in your pipeline." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mt-5 rounded-md border border-primary/30 bg-primary/5 p-4" aria-labelledby="deal-referrals-title">
      <h4 id="deal-referrals-title" className="flex items-center gap-2 text-base font-semibold">
        <UserPlus className="h-4 w-4 text-primary" aria-hidden />Who else should we help?
      </h4>
      <p className="mt-1 text-sm text-muted-foreground">Ask while they're still on the line. Optional.</p>
      <div className="mt-3 space-y-2">
        {rows.map((row, index) => (
          <div key={row.id} className="grid gap-2 sm:grid-cols-2">
            <Input
              aria-label={`Referral ${index + 1} first name`} placeholder="First name" autoComplete="off" maxLength={60}
              className="h-11" value={row.first_name} onChange={(event) => change(index, { first_name: event.target.value })}
            />
            <Input
              aria-label={`Referral ${index + 1} phone`} placeholder="Phone" inputMode="tel" autoComplete="off" maxLength={20}
              className="h-11" value={row.phone} onChange={(event) => change(index, { phone: event.target.value })}
            />
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" className="h-11" disabled={ready.length === 0 || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save to my pipeline"}
        </Button>
        {rows.length < MAX_REFERRALS && (
          <Button type="button" variant="outline" className="h-11" onClick={() => setRows((current) => [...current, blank()])}>
            <Plus className="mr-1 h-4 w-4" aria-hidden />Add another
          </Button>
        )}
      </div>
      {unfinished.some((row) => row.phone.trim() !== "") && (
        <p className="mt-2 text-sm text-muted-foreground">Each referral needs a first name and a 10-digit phone number.</p>
      )}
      {note && <p role="status" className={`mt-2 text-sm ${note.ok ? "text-emerald-500" : "text-destructive"}`}>{note.text}</p>}
    </section>
  );
}
