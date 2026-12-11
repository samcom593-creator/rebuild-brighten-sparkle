import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowRight, GraduationCap } from "lucide-react";

import { GlassCard } from "@/components/ui/glass-card";
import { QueryState } from "@/components/ui/query-state";
import { supabase } from "@/integrations/supabase/client";
import {
  LICENSING_LADDER,
  LICENSING_LADDER_KEYS,
  RECENTLY_LICENSED_KEY,
  RECENTLY_LICENSED_LABEL,
  countLadder,
  prelicensingHref,
  recentlyLicensedSince,
  shortName,
} from "@/lib/licensingProgress";

/**
 * Licensing progress on the owner's Home (2026-12-08).
 *
 * Sam: "very easy for me to see a breakdown of agents who pass their insurance license, pass
 * their course." Every number is a link to the Pre-Licensing page filtered to those people,
 * and the two groups he asked about by name (passed the exam, newly licensed) are listed here.
 *
 * Same rows and filters as the page (not terminated, not yet licensed), so a count here and the
 * list it opens always agree. Read on load and when the tab is reopened; no polling.
 */

type LadderRow = { id: string; first_name: string | null; last_name: string | null; license_progress: string | null };
type LicensedRow = { id: string; first_name: string | null; last_name: string | null; licensed_at: string | null };

const NAMES_SHOWN = 8;

function NameLine({ title, rows, href }: { title: string; rows: ReadonlyArray<{ id: string; first_name: string | null; last_name: string | null }>; href: string }) {
  if (rows.length === 0) return null;
  const shown = rows.slice(0, NAMES_SHOWN).map((row) => shortName(row.first_name, row.last_name)).join(", ");
  const more = rows.length - NAMES_SHOWN;
  return (
    <p className="text-sm leading-relaxed text-muted-foreground">
      <span className="font-semibold text-foreground">{title}: </span>
      {shown}
      {more > 0 && (
        <>
          {" "}
          <Link to={href} className="font-medium text-primary hover:underline">and {more} more</Link>
        </>
      )}
    </p>
  );
}

export function LicensingProgressCard() {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["licensing-progress-card"],
    queryFn: async (): Promise<{ ladder: LadderRow[]; licensed: LicensedRow[] }> => {
      const [ladder, licensed] = await Promise.all([
        supabase
          .from("applications")
          .select("id, first_name, last_name, license_progress, updated_at")
          .is("terminated_at", null)
          .neq("license_status", "licensed")
          .in("license_progress", LICENSING_LADDER_KEYS)
          .order("updated_at", { ascending: false })
          .limit(1000),
        supabase
          .from("applications")
          .select("id, first_name, last_name, licensed_at")
          .is("terminated_at", null)
          .eq("license_status", "licensed")
          .gte("licensed_at", recentlyLicensedSince())
          .order("licensed_at", { ascending: false })
          .limit(200),
      ]);
      if (ladder.error) throw ladder.error;
      if (licensed.error) throw licensed.error;
      return { ladder: (ladder.data ?? []) as LadderRow[], licensed: (licensed.data ?? []) as LicensedRow[] };
    },
    staleTime: 5 * 60_000,
  });

  const counts = useMemo(() => countLadder(data?.ladder ?? []), [data]);
  const passedExam = useMemo(() => (data?.ladder ?? []).filter((row) => row.license_progress === "passed_test"), [data]);
  const finishedCourse = useMemo(() => (data?.ladder ?? []).filter((row) => row.license_progress === "finished_course"), [data]);
  const licensed = data?.licensed ?? [];

  const tiles = [
    ...LICENSING_LADDER.filter((step) => !step.hideWhenEmpty || counts[step.key] > 0).map((step) => ({
      key: step.key as string,
      label: step.label as string,
      value: counts[step.key],
    })),
    { key: RECENTLY_LICENSED_KEY as string, label: RECENTLY_LICENSED_LABEL, value: licensed.length },
  ];

  return (
    <GlassCard className="p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <GraduationCap className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate">Licensing progress</span>
        </h3>
        <Link to="/dashboard/prelicensing" className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary hover:underline">
          Everyone <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        Who is in the course, who finished it, who passed the state exam and who just got licensed. Tap a number for the names.
      </p>

      {isLoading ? (
        <QueryState status="loading" label="licensing progress" />
      ) : isError ? (
        <QueryState status="error" label="licensing progress" error={error} onRetry={() => void refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {tiles.map((tile) => (
              <Link
                key={tile.key}
                to={prelicensingHref(tile.key)}
                aria-label={`${tile.label}: ${tile.value}`}
                className="min-h-11 rounded-lg border border-border bg-card p-3 transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]"
              >
                <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{tile.label}</p>
                <p className="mt-1.5 text-2xl font-bold leading-none tabular-nums text-foreground">{tile.value.toLocaleString()}</p>
              </Link>
            ))}
          </div>
          <div className="mt-3 space-y-1.5">
            <NameLine title="Passed the exam" rows={passedExam} href={prelicensingHref("passed_test")} />
            <NameLine title={RECENTLY_LICENSED_LABEL} rows={licensed} href={prelicensingHref(RECENTLY_LICENSED_KEY)} />
            <NameLine title="Finished the course, exam next" rows={finishedCourse} href={prelicensingHref("finished_course")} />
          </div>
        </>
      )}
    </GlassCard>
  );
}

export default LicensingProgressCard;
