import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import "@/styles/galaxy-dialer-dues.css";
import { OWNER_DUES_KEY, cashAppLink, dollars, duesLine, needsPayment, stopText, type MyDialerDues, type OwnerDues } from "@/lib/galaxyDialerDues";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };
const MY_KEY = ["galaxy-dialer", "my-dues"];


async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** The agent's dues card on the dialer page: where they stand, why a seat is off, and the Cash App "I paid" step. */
export function GalaxyDialerDues() {
  const cache = useQueryClient();
  const dues = useQuery({ queryKey: MY_KEY, queryFn: () => call<MyDialerDues>("galaxy_my_dialer_billing"), refetchInterval: 60_000, retry: 1 });
  const [cashName, setCashName] = useState("");
  const claim = useMutation({
    mutationFn: () => call<MyDialerDues>("galaxy_my_dialer_payment_claim", { p_cashapp_name: cashName.trim() || null }),
    onSuccess: (data) => cache.setQueryData(MY_KEY, data),
  });
  const d = dues.data;
  if (!d?.seat) return null;
  const link = cashAppLink(d.cashapp_tag, d.amount_cents);
  const off = d.on === false && !!d.off_reason;

  return (
    <section className={off ? "gdd gdd--off" : "gdd"} aria-label="Your dialer seat">
      {off ? <p className="gdd__head">Your seat is off. {stopText(d.off_reason)}</p> : null}
      <p className="gdd__line">{duesLine(d)}</p>
      {!d.free_reason || d.free_reason === "new" ? (
        <p className="gdd__rule">
          {d.streak ?? 0} of 7 dialing days since your last sale.{(d.day_n ?? 99) <= 7 ? " First week: a sale inside any 3 dialing days in a row." : ""}
        </p>
      ) : null}
      {needsPayment(d) ? (
        <div className="gdd__pay">
          {link ? (
            <a className="gdd__btn gdd__btn--cash" href={link} target="_blank" rel="noopener noreferrer">Pay {dollars(d.amount_cents)} on Cash App</a>
          ) : (
            <span className="gdd__note">Ask Sam for the Cash App tag.</span>
          )}
          <label className="gdd__field">
            <span>Your Cash App name</span>
            <input value={cashName} onChange={(e) => setCashName(e.target.value)} placeholder="$yourname" maxLength={60} autoComplete="off" />
          </label>
          <button type="button" className="gdd__btn" disabled={claim.isPending} onClick={() => claim.mutate()}>
            {claim.isPending ? "Sending" : "I paid"}
          </button>
        </div>
      ) : null}
      {claim.isError ? <p role="alert" className="gdd__note">That did not save. Press I paid again.</p> : null}
    </section>
  );
}

/** Owner: payments to verify and each seat's dues, inside Team and leads. */
export function GalaxyDialerOwnerDues() {
  const cache = useQueryClient();
  const dues = useQuery({ queryKey: OWNER_DUES_KEY, queryFn: () => call<OwnerDues>("galaxy_owner_dialer_billing"), refetchInterval: 30_000, retry: 1 });
  const decide = useMutation({
    mutationFn: (v: { id: string; ok: boolean }) => call<OwnerDues>("galaxy_owner_dialer_payment_decide", { p_id: v.id, p_ok: v.ok }),
    onSuccess: (data) => { cache.setQueryData(OWNER_DUES_KEY, data); void cache.invalidateQueries({ queryKey: ["galaxy-dialer", "floor"] }); },
  });
  const markPaid = useMutation({
    mutationFn: (user: string) => call<OwnerDues>("galaxy_owner_dialer_mark_paid", { p_user_id: user }),
    onSuccess: (data) => { cache.setQueryData(OWNER_DUES_KEY, data); void cache.invalidateQueries({ queryKey: ["galaxy-dialer", "floor"] }); },
  });
  if (dues.isLoading || !dues.data) return dues.isError ? <p role="alert" className="gdm__note">Dues did not load. Nothing was changed.</p> : null;
  const { waiting, seats, amount_cents, cashapp_tag } = dues.data;

  return (
    <section aria-labelledby="gdm-dues">
      <h3 id="gdm-dues" className="gdm__h">Seat dues · {dollars(amount_cents)} per seat per week</h3>
      <p className="gdm__note">{seats.filter(s => s.paid === "verified").length} verified · {seats.filter(s => s.paid === "claimed").length} awaiting verification · {seats.filter(s => !s.free_reason && (s.paid === "none" || s.paid === "rejected")).length} unpaid</p>
      {!cashapp_tag ? <p className="gdm__flag">No Cash App tag is set, so agents see "Ask Sam for the Cash App tag" instead of a pay button.</p> : null}
      {waiting.length ? (
        <ul className="gdm__rows">
          {waiting.map((p) => {
            const busy = decide.isPending && decide.variables?.id === p.id;
            return (
              <li key={p.id} className="gdm__row gdm__row--pay">
                <div className="gdm__who">
                  <b className="gdm__name">{p.name} says they paid {dollars(p.amount_cents)}</b>
                  <small>{p.cashapp_name ? `From ${p.cashapp_name}. ` : ""}Check Cash App first.</small>
                </div>
                <button type="button" className="gdm__act gdm__act--yes" disabled={busy} onClick={() => decide.mutate({ id: p.id, ok: true })}>Verify</button>
                <button type="button" className="gdm__act" disabled={busy} onClick={() => decide.mutate({ id: p.id, ok: false })}>Not received</button>
              </li>
            );
          })}
        </ul>
      ) : <p className="gdm__note">No payments waiting for you.</p>}
      {seats.some((s) => !s.free_reason && (s.paid === "none" || s.paid === "rejected")) ? (
        <ul className="gdm__rows">
          {seats.filter((s) => !s.free_reason && (s.paid === "none" || s.paid === "rejected")).map((s) => (
            <li key={s.user_id} className="gdm__row gdm__row--pay">
              <div className="gdm__who"><b className="gdm__name">{s.name}</b><small>Not paid this week</small></div>
              <button type="button" className="gdm__act" disabled={markPaid.isPending} onClick={() => markPaid.mutate(s.user_id)}>Mark paid</button>
            </li>
          ))}
        </ul>
      ) : null}
      {decide.isError || markPaid.isError ? <p role="alert" className="gdm__note">That did not save. Nothing was changed.</p> : null}
    </section>
  );
}
