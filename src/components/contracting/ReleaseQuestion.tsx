import { useId } from "react";
import { Input } from "@/components/ui/input";

/**
 * "Do you need a release?" on the hiring link, hire link and contracting profile.
 * Sam, 2026-12-09: the carriers are pre-populated so people tap instead of typing. Whatever they pick lands in
 * contract_release_answers, and ~/business-ops/release-forms/send.py emails the prefilled release form (plus
 * Ethos's reparenting form when Ethos is picked) within ten minutes.
 */
export const RELEASE_CARRIERS = [
  "Ethos", "Americo", "Mutual of Omaha", "Transamerica", "Corebridge", "American Amicable", "Aetna", "Aflac",
  "Foresters Financial", "Royal Neighbors", "American Home Life", "Chubb", "Baltimore Life", "KC Life",
  "InstaBrain", "Ameritas", "Liberty Bankers", "SBLI", "National General", "UAI", "Globe Life",
] as const;

export type ReleaseAnswer = { choice: "" | "yes" | "no"; names: string; picked?: string[] };
export const emptyRelease: ReleaseAnswer = { choice: "", names: "", picked: [] };

export function releasePayload(answer: ReleaseAnswer) {
  const typed = answer.names.split(/[,;\n]/).map(name => name.trim()).filter(Boolean);
  // A carrier that was tapped and also typed ("ethos") counts once, spelled the way the button spells it.
  const names = [...(answer.picked ?? []), ...typed]
    .filter((name, i, all) => all.findIndex(other => other.toLowerCase() === name.toLowerCase()) === i);
  if (answer.choice === "no") return { needs_release: false, release_carriers: [] };
  if (answer.choice !== "yes" || !names.length || names.length > 25 || names.some(name => name.length > 100)) return null;
  return { needs_release: true, release_carriers: names };
}

export default function ReleaseQuestion({ value, onChange }: { value: ReleaseAnswer; onChange: (v: ReleaseAnswer) => void }) {
  const id = useId();
  const picked = value.picked ?? [];
  const toggle = (carrier: string) =>
    onChange({ ...value, picked: picked.includes(carrier) ? picked.filter(c => c !== carrier) : [...picked, carrier] });
  return <fieldset className="space-y-2">
    <legend className="text-sm font-medium">Do you need a release from any current carrier?</legend>
    <div className="flex gap-5">{(["yes", "no"] as const).map(choice =>
      <label key={choice} className="flex min-h-10 items-center gap-2 text-sm">
        <input type="radio" name={id} required checked={value.choice === choice} onChange={() => onChange({ ...value, choice })} />
        {choice === "yes" ? "Yes, I need a release" : "No releases needed"}
      </label>)}</div>
    {value.choice === "yes" && <div className="space-y-2">
      <p className="text-sm">Tap every carrier you need released from. We email you the steps within about 15 minutes.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Carriers that need a release">
        {RELEASE_CARRIERS.map(carrier => {
          const on = picked.includes(carrier);
          return <button key={carrier} type="button" aria-pressed={on} onClick={() => toggle(carrier)}
            className={`min-h-10 rounded-full border px-3 text-sm transition-colors ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}>
            {carrier}
          </button>;
        })}
      </div>
      <label className="block space-y-1 text-sm">
        <span>Another carrier? Type it here, separated by commas.</span>
        <Input value={value.names} maxLength={2500} onChange={e => onChange({ ...value, names: e.target.value })} />
      </label>
    </div>}
  </fieldset>;
}
