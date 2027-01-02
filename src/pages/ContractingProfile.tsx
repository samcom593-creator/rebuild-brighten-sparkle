import { LicensedHandoff } from "@/components/onboarding/AgentTrainingVideo";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import ReleaseQuestion, { emptyRelease, releasePayload } from "@/components/contracting/ReleaseQuestion";
import { safeMgnUrl, MGN_CONTRACTING_URL } from "@/lib/contractingLinks";
import { useAuth } from "@/hooks/useAuth";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GlassCard } from "@/components/ui/glass-card";
import { cn } from "@/lib/utils";
import { npnLooksUnusual, UNUSUAL_NPN_NOTE } from "@/lib/npn";
import { INTAKE_LABEL, US_STATES, npnProblem, saveMyDetails, type DetailsValues, type IntakeField, type IntakeValues } from "@/lib/contractReview";

/**
 * Complete your contracting profile.
 *
 * The page the contracting email and link point to. It is behind the normal sign-in, so the person is identified by
 * their login (never by anything typed here), the form is prefilled from what the website already knows, and the save
 * can only ever write to their own profile. Nobody on staff types a name or an email for it.
 *
 * Five fields and nothing else: NPN, first name, last name, email, resident state. Saving them does NOT mean carrier
 * contracting is complete, and this page says so. It does not submit anything to any carrier.
 */

interface Mine {
  ok: boolean; error?: string; npn?: string | null; first_name?: string | null; last_name?: string | null; email?: string | null; resident_state?: string | null; saved?: boolean;
  release_carriers?: string[] | null;
  dob?: string | null; address_line1?: string | null; address_line2?: string | null; city?: string | null; zip?: string | null; details_saved?: boolean;
}

const EMPTY: IntakeValues = { npn: "", first_name: "", last_name: "", email: "", resident_state: "" };

export default function ContractingProfile() {
  usePageTitle("Contracting profile · Galaxy");
  const { user } = useAuth();
  return user ? <ContractingProfileForm key={user.id} userId={user.id} /> : null;
}

function ContractingProfileForm({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const mine = useQuery({
    queryKey: ["my-contracting-profile", userId],
    staleTime: 0,
    retry: 1,
    queryFn: async (): Promise<Mine> => {
      const { data, error } = await supabase.rpc("get_my_contracting_profile");
      if (error) throw new Error(error.message);
      return (data ?? { ok: false, error: "Your profile did not load." }) as unknown as Mine;
    },
  });

  const [release, setRelease] = useState(emptyRelease);
  const [values, setValues] = useState<IntakeValues>(EMPTY);
  const [problem, setProblem] = useState<{ field: IntakeField | "all" | null; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);

  // Fill the form once per load of the person's record, never on a re-render that would erase what they typed.
  const loadedAt = mine.dataUpdatedAt;
  // Opening this page is the "started contracting" signal My Team lists people by; recorded once per load, best effort.
  useEffect(() => {
    if (mine.data?.ok) void supabase.rpc("record_contracting_link_open" as never).then(() => undefined, () => undefined);
  }, [mine.data?.ok]);
  useEffect(() => {
    const d = mine.data;
    if (d?.ok && Array.isArray(d.release_carriers)) setRelease({ choice: d.release_carriers.length ? "yes" : "no", names: d.release_carriers.join(", ") });
    if (d?.ok) setValues({ npn: d.npn ?? "", first_name: d.first_name ?? "", last_name: d.last_name ?? "", email: d.email ?? "", resident_state: d.resident_state ?? "" });
  }, [loadedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k: IntakeField, v: string) => { setValues((s) => ({ ...s, [k]: v })); if (problem?.field === k) setProblem(null); setHandoffUrl(null); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const empty = (Object.keys(values) as IntakeField[]).find((k) => !values[k].trim());
    if (empty) { setProblem({ field: empty, text: `${INTAKE_LABEL[empty]} is needed.` }); return; }
    const npnIssue = npnProblem(values.npn);
    if (npnIssue) { setProblem({ field: "npn", text: npnIssue }); return; }
    const disclosure = releasePayload(release);
    if (!disclosure) { setProblem({ field: "all", text: "Answer the release question and list any carriers." }); return; }
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("save_my_contract_handoff", { p: { ...values, ...disclosure } });
      const r = data as unknown as { ok?: boolean; field?: string; error?: string; mgn_url?: string } | null;
      if (error || !r) { setProblem({ field: "all", text: error?.message ?? "The profile could not be saved." }); return; }
      if (r.ok) { setProblem(null); setHandoffUrl(safeMgnUrl(r.mgn_url) ?? MGN_CONTRACTING_URL); void qc.invalidateQueries({ queryKey: ["my-contracting-profile", userId] }); }
      else setProblem({ field: (r.field as IntakeField | "all" | null) ?? null, text: r.error ?? "Not saved. Try again." });
    } finally { setSaving(false); }
  };

  const err = (k: IntakeField) => (problem?.field === k ? <p role="alert" className="text-xs text-destructive">{problem.text}</p> : null);

  return (
    <div className="page-enter mx-auto w-full max-w-xl space-y-4 px-4 pb-24 pt-6 sm:px-6">
      <PageHeader title="Your contracting profile"
        subtitle="Details your team needs to start carrier requests."
        tone="royal" accent="purple" />

      {mine.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading your profile…</div>
      ) : mine.isError ? (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <p className="text-sm font-semibold text-foreground">Your profile did not load.</p>
          <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => void mine.refetch()}>Try again</Button>
        </div>
      ) : !mine.data?.ok ? (
        <GlassCard className="p-4"><p className="text-sm text-foreground" role="status">{mine.data?.error ?? "We could not find your profile."}</p><p className="mt-1 text-xs text-muted-foreground">Ask the person who invited you to check your account.</p></GlassCard>
      ) : handoffUrl ? (
        <>
          <p role="status" className="flex gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-primary" aria-hidden />Profile saved. Continue to MGN Agent Hub to complete contracting.</p>
          <LicensedHandoff agentEmail={values.email} onContinue={() => window.location.assign(handoffUrl)} />
        </>
      ) : (
        <form onSubmit={submit} noValidate className="galaxy-card space-y-4 border p-4 sm:p-5" aria-label="Contracting profile">
          {mine.data.saved ? <p className="text-xs text-muted-foreground">Your saved details are ready to review.</p> : <p className="text-xs text-muted-foreground">Check the details pulled from your account.</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="cp-first">{INTAKE_LABEL.first_name}</Label>
              <Input id="cp-first" autoComplete="given-name" value={values.first_name} onChange={(e) => set("first_name", e.target.value)} aria-invalid={problem?.field === "first_name" || undefined} className="h-11" />
              {err("first_name")}
            </div>
            <div className="space-y-1">
              <Label htmlFor="cp-last">{INTAKE_LABEL.last_name}</Label>
              <Input id="cp-last" autoComplete="family-name" value={values.last_name} onChange={(e) => set("last_name", e.target.value)} aria-invalid={problem?.field === "last_name" || undefined} className="h-11" />
              {err("last_name")}
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="cp-email">{INTAKE_LABEL.email}</Label>
            <Input id="cp-email" type="email" autoComplete="email" value={values.email} onChange={(e) => set("email", e.target.value)} aria-invalid={problem?.field === "email" || undefined} className="h-11" />
            {err("email")}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="cp-npn">{INTAKE_LABEL.npn}</Label>
              <Input id="cp-npn" inputMode="numeric" autoComplete="off" value={values.npn} onChange={(e) => set("npn", e.target.value)} aria-describedby={npnLooksUnusual(values.npn) ? "cp-npn-help cp-npn-unusual" : "cp-npn-help"} aria-invalid={problem?.field === "npn" || undefined} className="h-11" />
              <p id="cp-npn-help" className="text-xs text-muted-foreground">Your National Producer Number, digits only. Leading zeros stay.</p>
              {npnLooksUnusual(values.npn) ? <p id="cp-npn-unusual" className="text-sm text-foreground">{UNUSUAL_NPN_NOTE}</p> : null}
              {err("npn")}
            </div>
            <div className="space-y-1">
              <Label htmlFor="cp-state">{INTAKE_LABEL.resident_state}</Label>
              <select id="cp-state" value={values.resident_state} onChange={(e) => set("resident_state", e.target.value)} aria-invalid={problem?.field === "resident_state" || undefined}
                className={cn("h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]")}>
                <option value="">Choose a state</option>
                {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
              {err("resident_state")}
            </div>
          </div>
          <ReleaseQuestion value={release} onChange={setRelease} />
          {problem && (problem.field === "all" || problem.field === null) ? <p role="alert" className="text-sm text-destructive">{problem.text}</p> : null}
          <Button type="submit" className="h-11 w-full sm:w-auto" disabled={saving}>{saving ? "Saving…" : "Save my profile"}</Button>
          <p className="text-xs text-muted-foreground">Carrier approval is confirmed separately.</p>
        </form>
      )}
      {mine.data?.ok ? <CarrierDetails mine={mine.data} onSaved={() => void qc.invalidateQueries({ queryKey: ["my-contracting-profile", userId] })} /> : null}
    </div>
  );
}

/** DOB and residential address: carriers ask for them on the contracting request, and only the agent can supply them. */
function CarrierDetails({ mine, onSaved }: { mine: Mine; onSaved: () => void }) {
  const [v, setV] = useState<DetailsValues>({ dob: mine.dob ?? "", address_line1: mine.address_line1 ?? "", address_line2: mine.address_line2 ?? "", city: mine.city ?? "", zip: mine.zip ?? "" });
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const field = (k: keyof DetailsValues, val: string) => { setV((s) => ({ ...s, [k]: val })); setNote(null); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const r = await saveMyDetails(v);
      if (r.ok) { setNote({ ok: true, text: "Saved." }); onSaved(); }
      else setNote({ ok: false, text: r.error ?? "Not saved. Try again." });
    } finally { setSaving(false); }
  };
  return (
    <form onSubmit={save} noValidate className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Carrier details">
      <div>
        <h2 className="text-base font-semibold text-foreground">Carrier details</h2>
        <p className="text-xs text-muted-foreground">{mine.details_saved ? "Your date of birth and home address are on file." : "Add your date of birth and home address for carrier requests."}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="cd-dob">Date of birth</Label>
          <Input id="cd-dob" type="date" autoComplete="bday" value={v.dob} onChange={(e) => field("dob", e.target.value)} className="h-11" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cd-zip">ZIP</Label>
          <Input id="cd-zip" inputMode="numeric" autoComplete="postal-code" value={v.zip} onChange={(e) => field("zip", e.target.value)} className="h-11" />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="cd-a1">Street address</Label>
          <Input id="cd-a1" autoComplete="address-line1" value={v.address_line1} onChange={(e) => field("address_line1", e.target.value)} className="h-11" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cd-a2">Apt / unit (optional)</Label>
          <Input id="cd-a2" autoComplete="address-line2" value={v.address_line2} onChange={(e) => field("address_line2", e.target.value)} className="h-11" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cd-city">City</Label>
          <Input id="cd-city" autoComplete="address-level2" value={v.city} onChange={(e) => field("city", e.target.value)} className="h-11" />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">The state is the resident state saved above.</p>
      <Button type="submit" variant="outline" className="h-11 w-full sm:w-auto" disabled={saving}>{saving ? "Saving…" : "Save carrier details"}</Button>
      {note ? <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-sm text-foreground" : "text-sm text-destructive"}>{note.text}</p> : null}
    </form>
  );
}
