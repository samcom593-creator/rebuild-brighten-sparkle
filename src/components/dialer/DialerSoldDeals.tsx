import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { SubmitDealDialog } from "@/components/deals/SubmitDealDialog";
import { dialerStateName, soldLeadsToPost, type SoldLead, type UnpostedSale } from "@/lib/galaxyDialer";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const db = supabase as unknown as { rpc: Rpc };

const UNPOSTED_SALES_KEY = ["galaxy-dialer", "unposted-sales"] as const;

/** Never more than this many rows on the call screen; the rest wait their turn. */
const SHOWN = 3;

type Props = {
  /** Sold on this screen just now, newest last. The server learns of them a moment later. */
  fresh: SoldLead[];
  /** The deal form for this person opens by itself (once). */
  autoOpenKey: string | null;
  onAutoOpened: () => void;
  /** Posted or "Not a sale": the call screen forgets its own copy. */
  onDone: (key: string) => void;
  compact: boolean;
};

/**
 * Sold on the dialer goes straight into Post a Deal (Sam 12-10). The form opens with the person from the call filled in;
 * if the agent closes it, the row stays on the call screen, on every page, until the deal is posted or they say it was
 * not a sale. Sold calls from earlier sessions with no deal (Izayah's 99-minute sale on 12-10) show here too.
 */
export function DialerSoldDeals({ fresh, autoOpenKey, onAutoOpened, onDone, compact }: Props) {
  const queryClient = useQueryClient();
  const server = useQuery({
    queryKey: UNPOSTED_SALES_KEY,
    staleTime: 20_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<UnpostedSale[]> => {
      const { data, error } = await db.rpc("galaxy_my_unposted_dialer_sales");
      if (error) throw error;
      return Array.isArray(data) ? (data as UnpostedSale[]) : [];
    },
  });
  // A Sold reaches the server a few seconds after the tap; ask again then so "Not a sale" has its row.
  const freshCount = fresh.length;
  useEffect(() => {
    if (!freshCount) return;
    const t = window.setTimeout(() => { void queryClient.invalidateQueries({ queryKey: UNPOSTED_SALES_KEY }); }, 5000);
    return () => window.clearTimeout(t);
  }, [freshCount, queryClient]);

  // Rows gone from view before the server agrees (posted, or "Not a sale" pressed).
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  // The row whose form is open stays drawn until the form closes, so the "Deal saved" receipt is never cut off.
  const [openRow, setOpenRow] = useState<SoldLead | null>(null);

  const rows = useMemo(() => {
    const list = soldLeadsToPost(fresh, server.data).filter((s) => !gone.has(s.key));
    if (openRow && !list.some((s) => s.key === openRow.key)) list.unshift(openRow);
    return list;
  }, [fresh, server.data, gone, openRow]);

  const finish = (key: string) => {
    setGone((g) => new Set(g).add(key));
    onDone(key);
    void queryClient.invalidateQueries({ queryKey: UNPOSTED_SALES_KEY });
  };
  const opened = (s: SoldLead, isOpen: boolean, saved: boolean) => {
    if (isOpen) {
      setOpenRow(s);
      if (s.key === autoOpenKey) onAutoOpened();
      // Lists and pickers in the form open above the page, never above a full-screen dialer: leave full screen first.
      // empty-catch-allow:fullscreen-is-optional (the form still opens; only the dialer stays full screen)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      return;
    }
    setOpenRow((o) => (o?.key === s.key ? null : o));
    if (!saved) return;
    // Posted: stop asking even if the name or number was changed in the form, so the phone no longer matches.
    if (s.callLogId) void db.rpc("galaxy_dismiss_dialer_sale", { p_id: Number(s.callLogId), p_reason: "posted" });
    finish(s.key);
  };
  const notASale = async (s: SoldLead) => {
    if (!s.callLogId) return;
    const { data, error } = await db.rpc("galaxy_dismiss_dialer_sale", { p_id: Number(s.callLogId), p_reason: "not_a_sale" });
    if (error || !(data as { ok?: boolean } | null)?.ok) {
      toast.error("That did not save. Try again.");
      return;
    }
    finish(s.key);
  };

  if (rows.length === 0) return null;
  const shown = rows.slice(0, SHOWN);
  const more = rows.length - shown.length;

  return (
    <section className={compact ? "gcs-sold gcs-sold--compact" : "gcs-sold"} aria-label="Sold, deal not posted">
      {shown.map((s) => {
        const name = [s.firstName, s.lastName].filter(Boolean).join(" ") || "Your client";
        const first = s.firstName || "this client";
        return (
          <div key={s.key} className="gcs-sold__row">
            <p className="gcs-sold__text">
              <b>Sold: {name}{s.state ? ` · ${dialerStateName(s.state)}` : ""}</b>
              <span>Post the deal so it counts.</span>
            </p>
            <div className="gcs-sold__actions">
              <SubmitDealDialog
                trigger={(
                  <button type="button" className={compact ? "gcs__mini-btn gcs__mini-btn--deal" : "gcs__btn gcs__btn--go gcs__btn--small gcs-sold__post"}>
                    <FilePlus2 className="size-4" aria-hidden />Post the deal
                  </button>
                )}
                initialClient={s.captured?.initialClient ?? { firstName: s.firstName, lastName: s.lastName, phone: s.phone, dob: s.dob }}
                initialDeal={s.captured?.initialDeal ?? { leadSource: s.leadSource || null }}
                title={`Post the deal for ${first}`}
                description="Check the client and policy details, then post."
                autoOpen={s.key === autoOpenKey}
                onOpenChange={(isOpen, how) => opened(s, isOpen, how.saved)}
              />
              {s.callLogId && !compact ? (
                <button type="button" className="gcs-sold__no" onClick={() => void notASale(s)}>Not a sale</button>
              ) : null}
            </div>
          </div>
        );
      })}
      {more > 0 ? <p className="gcs-sold__more">{more} more {more === 1 ? "sale" : "sales"} to post after these.</p> : null}
    </section>
  );
}
