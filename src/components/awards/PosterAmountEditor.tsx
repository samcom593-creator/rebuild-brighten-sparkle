import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { teamScore } from "@/lib/teamScore";
import { parsePosterAmount, posterDollars } from "@/lib/productionPosterImage";

export function PosterAmountEditor({ day, userId, original, saved }: {
  day: string; userId: string; original: number; saved: number | null;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [expected, setExpected] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const parsed = parsePosterAmount(draft);
  const save = useMutation({
    mutationFn: async (value: number | null) => {
      const { data, error } = await supabase.rpc("save_award_poster_amount", { p_day: day, p_amount: value, p_expected: expected });
      if (error) throw error;
      if (data !== value) throw new Error("Unexpected saved amount");
      return value;
    },
    onSuccess: value => {
      client.setQueryData(["award-poster-amount", userId, day], value);
      setMessage(value === null ? "Original production amount restored." : `Poster amount saved at ${posterDollars(value)}.`);
      setOpen(false);
    },
    onError: error => {
      if ("code" in error && error.code === "40001") {
        void client.invalidateQueries({ queryKey: ["award-poster-amount", userId, day] });
        setMessage("The amount changed elsewhere. Reopen the editor to see the latest value.");
        setOpen(false);
      } else setMessage("Could not save this amount. Your edit is still here.");
    },
  });
  return <div className="daily-awards__editor">
    {open ? <form onSubmit={e => { e.preventDefault(); if (parsed !== null && !save.isPending) save.mutate(teamScore(parsed)); }}>
      <label>Production before team bonus ($)
        <Input type="text" inputMode="decimal" required autoFocus value={draft} disabled={save.isPending}
          onChange={e => setDraft(e.target.value)} aria-invalid={parsed === null} />
      </label>
      <p>{parsed === null ? "Enter a dollar amount with up to two decimal places." : `Team award with the $10,000 bonus: ${posterDollars(teamScore(parsed))}.`}</p>
      <div className="daily-awards__actions">
        <Button size="sm" type="submit" disabled={parsed === null || save.isPending}>{save.isPending ? "Saving…" : "Save amount"}</Button>
        <Button size="sm" type="button" variant="outline" disabled={save.isPending} onClick={() => { setOpen(false); setMessage(""); }}>Cancel</Button>
        {saved !== null && <Button size="sm" type="button" variant="ghost" disabled={save.isPending}
          onClick={() => save.mutate(null)}>Restore original {posterDollars(original)}</Button>}
      </div>
    </form> : <Button type="button" size="sm" variant="outline" onClick={() => {
      setDraft(String(saved === null ? original : Math.max(0, saved - teamScore(0)))); setExpected(saved); setMessage(""); setOpen(true);
    }}>Edit production amount</Button>}
    {message && <p role="status">{message}</p>}
  </div>;
}
