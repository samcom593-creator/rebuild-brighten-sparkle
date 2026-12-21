import { birthDateIso, birthDateLabel, leadAge } from "@/lib/galaxyDialer";

export function clientBirthDate(raw: unknown) {
  const iso = typeof raw === "string" ? birthDateIso(raw) : null;
  if (!iso || leadAge(iso) === null) return null;
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export function ClientAge({ dob, age }: { dob: unknown; age?: unknown }) {
  const iso = clientBirthDate(dob);
  const value = leadAge(iso ?? undefined) ?? (typeof age === "number" && Number.isInteger(age) && age > 0 && age <= 120 ? age : null);
  return <div className="col-span-full flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-muted/40 px-3 py-2">
    <span className="font-semibold">Age <strong className="text-2xl tabular-nums">{value ?? "—"}</strong></span>
    <span className="text-sm">Date of birth <strong className="text-base tabular-nums">{birthDateLabel(iso) ?? "Not on file"}</strong></span>
  </div>;
}
