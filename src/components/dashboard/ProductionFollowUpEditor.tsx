import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/queryState";

export function ProductionFollowUpEditor({ id, name, today, due, note }: {
  id: string;
  name: string;
  today: string;
  due: string | null;
  note: string | null;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [text, setText] = useState("");
  const update = useMutation({
    mutationFn: async (complete: boolean) => {
      const { error } = await supabase.rpc("owner_record_production_followup", {
        p_agent_id: id,
        p_next_on: complete ? null : date,
        p_note: complete ? null : text,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      setOpen(false);
      void Promise.all([
        client.invalidateQueries({ queryKey: ["owner-hire-followup-roster"] }),
        client.invalidateQueries({ queryKey: ["owner-production-worklist"] }),
        client.invalidateQueries({ queryKey: ["owner-onboarding-dashboard"] }),
        client.invalidateQueries({ queryKey: ["team-checkins"] }),
      ]);
    },
  });

  function toggle() {
    if (!open) {
      setDate(due && due >= today ? due : today);
      setText(note ?? "");
      update.reset();
    }
    setOpen(!open);
  }

  return (
    <div className="text-sm">
      <button type="button" className="min-h-11 text-left font-medium text-primary underline-offset-4 hover:underline"
        aria-label={`${due ? "Edit follow-up for" : "Set follow-up for"} ${name}`}
        aria-expanded={open} onClick={toggle}>
        {due ? "Edit follow-up" : "Set follow-up"}
      </button>
      {open && (
        <form className="space-y-2 rounded-lg border border-border bg-background p-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
          onSubmit={(event) => { event.preventDefault(); update.mutate(false); }}>
          <label className="block font-medium">
            Follow-up date
            <Input type="date" className="mt-1" min={today} value={date} required onChange={(event) => setDate(event.target.value)} />
          </label>
          <label className="block font-medium">
            What happens next
            <Textarea className="mt-1" maxLength={500} value={text} required onChange={(event) => setText(event.target.value)} />
          </label>
          {update.isError && <p role="alert" className="text-destructive">{errorMessage(update.error)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={update.isPending || !text.trim()}>Save follow-up</Button>
            {due && <Button type="button" variant="outline" disabled={update.isPending}
              onClick={() => update.mutate(true)}>Mark complete</Button>}
          </div>
        </form>
      )}
    </div>
  );
}
