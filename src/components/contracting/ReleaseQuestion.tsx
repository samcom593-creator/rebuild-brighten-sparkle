import { useId } from "react";
import { Input } from "@/components/ui/input";

export type ReleaseAnswer = { choice: "" | "yes" | "no"; names: string };
export const emptyRelease: ReleaseAnswer = { choice: "", names: "" };

export function releasePayload(answer: ReleaseAnswer) {
  const names = answer.names.split(/[,;\n]/).map(name => name.trim()).filter(Boolean);
  if (answer.choice === "no") return { needs_release: false, release_carriers: [] };
  if (answer.choice !== "yes" || !names.length || names.length > 25 || names.some(name => name.length > 100)) return null;
  return { needs_release: true, release_carriers: [...new Set(names)] };
}

export default function ReleaseQuestion({ value, onChange }: { value: ReleaseAnswer; onChange: (v: ReleaseAnswer) => void }) {
  const id = useId();
  return <fieldset className="space-y-2">
    <legend className="text-sm font-medium">Do you need a release from any current carrier?</legend>
    <div className="flex gap-5">{(["yes", "no"] as const).map(choice =>
      <label key={choice} className="flex min-h-10 items-center gap-2 text-sm">
        <input type="radio" name={id} required checked={value.choice === choice} onChange={() => onChange({ ...value, choice })} />
        {choice === "yes" ? "Yes, I need a release" : "No releases needed"}
      </label>)}</div>
    {value.choice === "yes" && <label className="block space-y-1 text-sm">
      <span>Which carriers? Separate names with commas.</span>
      <Input required value={value.names} maxLength={2500} onChange={e => onChange({ ...value, names: e.target.value })} />
    </label>}
  </fieldset>;
}
