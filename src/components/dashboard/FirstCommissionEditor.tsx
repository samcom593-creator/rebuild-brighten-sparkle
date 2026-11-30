import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/queryState";
import type { ProductionHire } from "@/lib/ownerProductionWorklist";

export function FirstCommissionEditor({ hire, today }: { hire: ProductionHire; today: string }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(hire.recorded_paid_day ?? today);
  const [reference, setReference] = useState(hire.statement_ref ?? "");
  const save = useMutation({
    mutationFn: async (voidReceipt: boolean) => {
      const { error } = await supabase.rpc("owner_record_first_commission", {
        p_agent_id: hire.agent_id,
        p_paid_on: voidReceipt ? null : date,
        p_statement_ref: voidReceipt ? null : reference,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["owner-production-worklist"] });
      setOpen(false);
    },
  });

  return (
    <div className="text-sm">
      <button type="button" aria-expanded={open} className="min-h-11 text-left font-medium text-primary underline-offset-4 hover:underline"
        onClick={() => {
          setDate(hire.recorded_paid_day ?? today);
          setReference(hire.statement_ref ?? "");
          save.reset();
          setOpen(!open);
        }}>
        {hire.recorded_paid_day ? "Edit commission evidence" : "Record verified commission"}
      </button>
      {open && (
        <form className="space-y-2 rounded-lg border border-border bg-background p-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
          onSubmit={(event) => { event.preventDefault(); save.mutate(false); }}>
          <label className="block font-medium">
            Paid date
            <Input type="date" className="mt-1" min={hire.hire_day} max={today} required value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <label className="block font-medium">
            Carrier statement reference
            <Input className="mt-1" maxLength={120} required value={reference} onChange={(event) => setReference(event.target.value)} />
          </label>
          <p className="text-xs text-muted-foreground">Use the reference for a confirmed agent commission. Keep client and bank details out of this field.</p>
          {save.isError && <p role="alert" className="text-destructive">{errorMessage(save.error)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending || !reference.trim()}>Save commission</Button>
            {hire.recorded_paid_day && <Button type="button" variant="outline" disabled={save.isPending}
              onClick={() => save.mutate(true)}>Void evidence</Button>}
          </div>
        </form>
      )}
    </div>
  );
}
