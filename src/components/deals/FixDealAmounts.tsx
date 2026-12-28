import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/components/ui/query-state";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import { looseSupabase } from "@/lib/looseSupabase";
import { PAYMENTS_A_YEAR, PREMIUM_VS_FACE_ERROR, premiumCoversFace } from "@/lib/dealAmounts";

// Sam 2026-12-17: the agent who posted a deal fixes a mistyped premium or face amount here.
// fix_my_deal_amounts owns the rules (own deal, not yet confirmed by the carrier) and keeps the old numbers on record.

type DealAmounts = {
  id: string; version: number; modal_premium: number | null; monthly_premium: number | null;
  face_amount: number | null; premium_mode: string | null;
};

const dollars = (value: number) => value.toLocaleString(undefined, { style: "currency", currency: "USD" });
const toNumber = (value: string) => Number(value.replace(/[$,\s]/g, ""));

export function FixDealAmounts({ dealId, clientName, startOpen = false }: { dealId: string; clientName: string | null; startOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  const [premium, setPremium] = useState<string | null>(null);
  const [face, setFace] = useState<string | null>(null);

  const deal = useQuery({
    queryKey: ["deal-amounts", dealId],
    enabled: open,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.from<DealAmounts>("deals")
        .select("id, version, modal_premium, monthly_premium, face_amount, premium_mode").eq("id", dealId).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("This deal could not be opened.");
      return data;
    },
  });

  const perYear = PAYMENTS_A_YEAR[deal.data?.premium_mode ?? ""];
  const premiumText = premium ?? String(deal.data?.modal_premium ?? "");
  const faceText = face ?? String(deal.data?.face_amount ?? "");
  const newPremium = toNumber(premiumText);
  const newFace = toNumber(faceText);
  const problem = !(newPremium > 0) ? "Enter the premium."
    : !(newFace > 0) ? "Enter the face amount."
      : premiumCoversFace(newPremium * (perYear ?? 12), newFace) ? PREMIUM_VS_FACE_ERROR : null;
  const unchanged = newPremium === Number(deal.data?.modal_premium) && newFace === Number(deal.data?.face_amount);

  const close = () => { setOpen(false); setPremium(null); setFace(null); };
  const save = useMutation({
    mutationFn: async () => {
      if (!deal.data) throw new Error("This deal could not be opened.");
      const { data, error } = await looseSupabase.rpc<{ ok?: boolean; annualPremium?: number }>("fix_my_deal_amounts", {
        p_deal_id: dealId, p_payment: newPremium, p_face: newFace, p_expected_version: deal.data.version,
      });
      if (error) throw error;
      if (!data?.ok) throw new Error("The change could not be confirmed. Refresh to check the deal.");
      return data;
    },
    onSuccess: (data) => {
      toast.success(`Fixed. ${clientName || "This deal"} now counts as ${dollars(Number(data.annualPremium))} a year.`);
      close();
      void queryClient.invalidateQueries({ queryKey: ["deal-amounts", dealId] });
      void queryClient.invalidateQueries({ queryKey: ["book-standing"] });
      void queryClient.invalidateQueries({ queryKey: ["deal-by-key"] });
      return invalidateOperationalTruth(queryClient);
    },
    onError: () => { void deal.refetch(); },
  });

  if (!open) {
    return <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Fix premium or face amount</Button>;
  }
  return (
    <section aria-label="Fix this deal" className="max-w-md space-y-3 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
      <p className="font-semibold">Fix this deal{clientName ? ` · ${clientName}` : ""}</p>
      {deal.isPending && <p role="status">Opening the deal…</p>}
      {deal.isError && <p role="alert" className="text-destructive">{errorMessage(deal.error)}</p>}
      {deal.data && !perYear && <p role="alert">This payment type has to be fixed by Sam.</p>}
      {deal.data && perYear && (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (!problem && !unchanged) save.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`fix-premium-${dealId}`}>{perYear === 12 ? "Monthly premium" : "Premium (per payment)"}</Label>
              <Input id={`fix-premium-${dealId}`} inputMode="decimal" value={premiumText} onChange={(event) => setPremium(event.target.value)} className="h-11 sm:h-10" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`fix-face-${dealId}`}>Face amount</Label>
              <Input id={`fix-face-${dealId}`} inputMode="decimal" value={faceText} onChange={(event) => setFace(event.target.value)} className="h-11 sm:h-10" />
            </div>
          </div>
          <p>{problem ?? `Counts as ${dollars(newPremium * perYear)} a year.`}</p>
          {save.isError && <p role="alert" className="text-destructive">{errorMessage(save.error)}</p>}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={Boolean(problem) || unchanged || save.isPending}>{save.isPending ? "Saving…" : "Save the fix"}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={close}>Cancel</Button>
          </div>
        </form>
      )}
      {deal.isError && <Button type="button" size="sm" variant="outline" onClick={() => void deal.refetch()}>Try again</Button>}
    </section>
  );
}
