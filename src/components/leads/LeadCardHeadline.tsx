import { Flame, MapPin, ShieldCheck, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { BIG_POLICY_MONTHLY, carrierTone, leadCarrier, monthlyPremium, policyStanding, type CardRow, type NamedRow } from "@/lib/leadCarrier";

// My Leads, the card face (Sam, 2026-12-29: "make the leads a lot more visually pleasing, easier to read, gamified ...
// different carriers ... put them as one filter, like Mutual leads"). Everything here is client information the card
// already carried: the carrier, the premium, the face amount and the policy's status. Never a grade or a list name.

const money = (v: unknown, digits = 2) => typeof v === "number" && Number.isFinite(v) && v > 0
  ? v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(v) ? 0 : Math.min(2, digits), maximumFractionDigits: digits }) : null;

/** The round initials circle, tinted by the carrier. */
export function LeadAvatar({ lead }: { lead: NamedRow }) {
  const tone = carrierTone(leadCarrier(lead));
  const initials = [lead.first_name, lead.last_name].map((p) => (p ?? "").trim().charAt(0).toUpperCase()).join("") || "?";
  return (
    <span aria-hidden="true" className={cn("mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold", tone.avatar)}>
      {initials}
    </span>
  );
}

/** One line under the name: carrier, premium, face amount and status, readable at a glance on a closed card. */
export function LeadHeadline({ lead, state }: { lead: CardRow; state: string | null }) {
  const carrier = leadCarrier(lead);
  const tone = carrierTone(carrier);
  const premium = money(lead.attrs?.policy_monthly_premium);
  const annual = premium ? null : money(lead.attrs?.policy_annual_premium);
  const face = money(lead.attrs?.policy_face_amount, 0);
  const standing = policyStanding(lead.attrs?.policy_standing);
  const monthly = monthlyPremium(lead);
  const policyholder = !!carrier || premium !== null || annual !== null || face !== null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="lead-headline">
      {state && (
        <span className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background/60 px-1.5 py-0.5 font-semibold tabular-nums">
          <MapPin className="h-3 w-3" aria-hidden="true" />{state}
        </span>
      )}
      {carrier && <span className={cn("rounded-md border px-1.5 py-0.5 font-semibold", tone.badge)}>{carrier}</span>}
      {policyholder && (premium || annual
        ? <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">{premium ? `${premium} monthly` : `${annual} yearly`}</span>
        : <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">Monthly premium not on file</span>)}
      {!premium && annual && monthly !== null && <span>About {money(monthly)} monthly</span>}
      {policyholder && (face
        ? <span className="rounded-md bg-muted/60 px-1.5 py-0.5 font-medium tabular-nums">Face {face}</span>
        : <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">Face amount not on file</span>)}
      {standing && (
        <span className={cn("inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 font-medium",
          standing.good === true ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
            : standing.good === false ? "border-amber-500/50 text-amber-700 dark:text-amber-300" : "border-border text-muted-foreground")}>
          {standing.good === true && <ShieldCheck className="h-3 w-3" aria-hidden="true" />}{standing.label}
        </span>
      )}
      {monthly !== null && monthly >= BIG_POLICY_MONTHLY && (
        <span className="inline-flex items-center gap-0.5 rounded-md bg-orange-500/15 px-1.5 py-0.5 font-semibold text-orange-700 dark:text-orange-300">
          <Flame className="h-3 w-3" aria-hidden="true" />Big policy
        </span>
      )}
    </div>
  );
}

/** "Every carrier" plus one pill per carrier on the agent's list, with how many leads each holds. */
export function CarrierFilterBar({ counts, value, onChange }: {
  counts: ReadonlyMap<string,number>; value: string; onChange: (carrier: string) => void;
}) {
  const list = [...counts.entries()].filter(([name]) => !!name).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pill = "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold motion-safe:transition-colors disabled:opacity-50 data-[on=true]:text-primary-foreground";
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by carrier" data-testid="carrier-filter">
      <button type="button" data-on={value === ""} aria-pressed={value === ""} onClick={() => onChange("")}
        className={cn(pill, "border-border bg-background hover:bg-muted data-[on=true]:border-primary data-[on=true]:bg-primary")}>
        Every carrier <span className="tabular-nums opacity-80">{(counts.get("") ?? 0).toLocaleString()}</span>
      </button>
      {list.map(([carrier, n]) => {
        const tone = carrierTone(carrier);
        return (
          <button key={carrier} type="button" disabled={!n && value !== carrier} data-on={value === carrier} aria-pressed={value === carrier} onClick={() => onChange(value === carrier ? "" : carrier)}
            className={cn(pill, "bg-background hover:bg-muted", tone.badge, tone.pill)}>
            {carrier} <span className="tabular-nums opacity-80">{n.toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}

const MILESTONES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

/** The agent's run on this list: results saved, sales, leads left, and how far to the next milestone. */
export function LeadRunScoreboard({ worked, sold, toCall }: { worked: number; sold: number; toCall: number }) {
  const next = MILESTONES.find((m) => m > worked) ?? Math.ceil((worked + 1) / 1000) * 1000;
  const prev = [...MILESTONES].reverse().find((m) => m <= worked) ?? 0;
  const pct = Math.max(4, Math.min(100, Math.round(((worked - prev) / Math.max(1, next - prev)) * 100)));
  const tile = "flex min-w-[6.5rem] flex-1 flex-col rounded-xl border px-3 py-2";
  return (
    <div className="w-full space-y-2" data-testid="lead-run-scoreboard">
      <div className="flex flex-wrap gap-2">
        <div className={cn(tile, "border-primary/30 bg-primary/10")}>
          <span className="text-2xl font-bold leading-none tabular-nums">{worked.toLocaleString()}</span>
          <span className="mt-1 text-xs text-muted-foreground">results saved</span>
        </div>
        <div className={cn(tile, "border-amber-500/40 bg-amber-500/10")}>
          <span className="inline-flex items-center gap-1 text-2xl font-bold leading-none tabular-nums text-amber-700 dark:text-amber-300">
            <Trophy className="h-5 w-5" aria-hidden="true" />{sold.toLocaleString()}
          </span>
          <span className="mt-1 text-xs text-muted-foreground">sold</span>
        </div>
        <div className={cn(tile, "border-emerald-500/40 bg-emerald-500/10")}>
          <span className="text-2xl font-bold leading-none tabular-nums text-emerald-700 dark:text-emerald-300">{toCall.toLocaleString()}</span>
          <span className="mt-1 text-xs text-muted-foreground">ready to call now</span>
        </div>
      </div>
      <div className="space-y-1">
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className="h-2 rounded-full bg-gradient-to-r from-primary to-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          <strong className="text-foreground">{(next - worked).toLocaleString()} more result{next - worked === 1 ? "" : "s"}</strong> to reach {next.toLocaleString()}.
        </p>
      </div>
    </div>
  );
}

/** A pack's own count: how many of its leads have a result. */
export function PackProgress({ done, total }: { done: number; total: number }) {
  if (total <= 0) return null;
  const pct = Math.round((done / total) * 100);
  return (
    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground" data-testid="pack-progress">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className="block h-1.5 rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </span>
      {done.toLocaleString()}/{total.toLocaleString()} done
    </span>
  );
}
