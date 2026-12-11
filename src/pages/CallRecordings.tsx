// CallRecordings — Learn > My recordings / Team recordings (Sam, 2026-12-09).
//
// "All calls should be recorded and saved as transcripts. Within the manager's portal, go to learn mode, team
// recordings, see their team recordings; agents see their own." Every Galaxy Dialer call is recorded; the Mac job
// ~/business-ops/galaxy-dialer/scripts/recordings-ingest.py copies each one into private storage every 5 minutes and
// transcribes it. call_recordings_list() decides the rows (own calls; only the owner sees everyone, Sam 12-10) and
// returns the transcript (numbers removed for everyone but the owner). Audio plays through CallAudioPlayer, which
// signs a short-lived link only after call_audio_for() admits the caller: no recording is ever publicly readable.
//
// Sam 12-11 ("Major said one of his recent calls that he sold, the client data is blocked out and he has no way to
// call it"): each call also carries the client's full name and number (withheld when the number is do-not-call), and a
// Call back button opens the dialer with that number typed in. Transcript digits stay hidden (SSN, bank).
import { useMemo, useRef, useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, Mic, PhoneCall, Search, Users } from "lucide-react";
import { looseSupabase } from "@/lib/looseSupabase";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { toSeconds } from "@/lib/callAudio";
import { drills, drillPath, practiceTopics } from "@/lib/recordingPractice";
import { isSamEmail } from "@/lib/samOnly";
import { formatPhoneDisplay } from "@/lib/phone";
import { callBackHref } from "@/lib/galaxyDialPad";

type View = "mine" | "team";
interface Segment { t?: string; s?: number; text?: string; sp?: string }
export interface RecordingRow {
  call_id: string;
  call_started_at: string | null;
  agent_id: string | null;
  agent_name: string | null;
  dialer_login: string | null;
  source: "galaxy_dialer" | "readymode";
  campaign_name: string | null;
  disposition: string | null;
  duration_seconds: number | null;
  lead_first_name: string | null;
  transcript: Segment[] | null;
  numbers_hidden: boolean;
  lead_last_name: string | null;
  /** Ten digits, or null when there is no number or it is do-not-call. */
  lead_phone10: string | null;
}

const clientOf = (r: RecordingRow) => [r.lead_first_name, r.lead_last_name].map(v => v?.trim()).filter(v => v && v.toLowerCase() !== "unknown").join(" ") || "Client";

const PAGE = 60;

async function fetchPage(view: View, before: string | null): Promise<RecordingRow[]> {
  const { data, error } = await looseSupabase.rpc<RecordingRow[]>("call_recordings_list", { p_view: view, p_limit: PAGE, p_before: before });
  if (error) throw error;
  return data ?? [];
}

const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const segTime = (s: Segment) => s.t ?? (typeof s.s === "number" ? mmss(Math.floor(s.s)) : "");

export default function CallRecordings() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  // Sam 12-10: only he opens other people's calls; everyone else sees their own.
  const owner = isSamEmail(user?.email);
  const view: View = owner && params.get("view") === "team" ? "team" : "mine";
  usePageTitle(view === "team" ? "Team recordings" : "My recordings");
  const [search, setSearch] = useState("");
  const target = params.get("call");
  const targetTime = Date.parse(params.get("at") ?? "");
  const before = target && Number.isFinite(targetTime) ? new Date(targetTime + 1).toISOString() : null;
  const q = useInfiniteQuery({
    queryKey: ["call-recordings", user?.id, view, before],
    enabled: !!user,
    refetchInterval: 30_000,
    initialPageParam: before,
    queryFn: ({ pageParam }) => fetchPage(view, pageParam),
    getNextPageParam: (last) => (last.length < PAGE ? undefined : last[last.length - 1]?.call_started_at ?? undefined),
  });
  const rows = useMemo(() => {
    const all = q.data?.pages.flat() ?? [];
    if (target) return all.filter(r => r.call_id === target);
    const term = search.trim().toLowerCase();
    if (!term) return all;
    const digits = term.replace(/\D/g, "");
    return all.filter((r) => [r.agent_name, r.dialer_login, r.lead_first_name, r.lead_last_name, r.campaign_name, r.disposition]
      .some((v) => (v ?? "").toLowerCase().includes(term)) || (digits.length >= 4 && (r.lead_phone10 ?? "").includes(digits)));
  }, [q.data, search, target]);

  const practice = useMemo(() => practiceTopics(q.data?.pages.flat() ?? []), [q.data]);
  const top = practice.topics[0];

  return (
    <div className="space-y-4 call-recordings">
      <PageHeader
        tone="hot"
        icon={view === "team" ? <Users className="h-5 w-5" aria-hidden /> : <Mic className="h-5 w-5" aria-hidden />}
        eyebrow="Learn"
        title={view === "team" ? "Team recordings" : "My recordings"}
        subtitle={view === "team"
          ? "Every call on the dialer, recorded and transcribed. Only you can open these."
          : "Every call you make is recorded and transcribed. Play it back and read what was said."}
      />
      {view === "mine" && top && (
        <PracticeMoment key={JSON.stringify([user?.id, top.id, top.callId])} topic={top} reviewed={practice.reviewed} />

      )}
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Recordings" className="flex rounded-lg border border-primary/40 bg-black p-0.5">
          {(owner ? (["mine", "team"] as View[]) : (["mine"] as View[])).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} type="button"
              onClick={() => setParams(v === "team" ? { view: "team" } : {}, { replace: true })}
              className={cn("rounded-md px-3 py-1.5 text-sm font-semibold transition-colors",
                view === v ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:text-foreground")}>
              {v === "team" ? "Team" : "Mine"}
            </button>
          ))}
        </div>
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-primary" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={view === "team" ? "Agent, client, phone, result" : "Client, phone, result"}
            className="border-primary/40 bg-black pl-8" aria-label="Search recordings" />
        </div>
      </div>

      {q.isPending ? (
        <div className="space-y-2">
          {/* stable-key-allow:static skeleton */}
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
        </div>
      ) : q.isError ? (
        <div role="alert" className="rounded-xl border border-primary/50 bg-black p-4 text-sm">
          Recordings could not load. <Button size="sm" variant="outline" className="ml-2" onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-primary/40 bg-black p-6 text-sm">
          {target ? "This recording is unavailable for this account." : search ? "No recording matches that search." : view === "team"
            ? "No team recordings yet. Calls show here a few minutes after they end."
            : <>No recordings yet. Calls on the <Link to="/dashboard/dialer" className="font-semibold text-primary underline-offset-2 hover:underline">Galaxy Dialer</Link> show here a few minutes after they end.</>}
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => <RecordingItem key={r.call_id} row={r} initiallyOpen={r.call_id === target} showAgent={view === "team"} />)}
        </ul>
      )}

      {q.hasNextPage && !search && !target ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? "Loading…" : "Older calls"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function PracticeMoment({ topic, reviewed }: { topic: ReturnType<typeof practiceTopics>["topics"][number]; reviewed: number }) {
  const [step, setStep] = useState<"review" | "practice" | "ready">("review");
  const seconds = toSeconds(topic.stamp);
  return (
    <section className="space-y-2 rounded-xl border border-primary/40 bg-black p-4">
      <h2 className="font-semibold">{topic.declined ? "Potential conversion leak" : "Practice focus"} · {topic.label}</h2>
      <p className="text-sm text-muted-foreground">Mentioned in {topic.count} of {reviewed} loaded Galaxy transcripts. {topic.declined} of those calls were marked “Not interested.”</p>
      {step === "review" && <Button size="sm" onClick={() => setStep("practice")}>Practice this moment</Button>}
      {step === "practice" && <>
        <blockquote className="border-l-2 border-primary pl-3 text-sm">{topic.phrase}</blockquote>
        <CallAudioPlayer callId={topic.callId} moments={seconds === null ? [] : [{ t: topic.stamp, label: "Hear this moment" }]} />
        <p className="text-sm"><strong>Say your response aloud.</strong> {topic.action}</p>
        <Button size="sm" onClick={() => setStep("ready")}>I practiced my response</Button>
        <Link className="ml-3 text-sm underline" to={drillPath(topic.id)}>Get scored in Call Lab</Link>
      </>}
      {step === "ready" && <>
        <p className="text-sm"><strong>On your next call:</strong> {topic.action}</p>
        <Button size="sm" asChild><Link to="/dashboard/dialer">Return to dialing</Link></Button>
      </>}
    </section>
  );
}

function RecordingItem({ row, showAgent, initiallyOpen }: { row: RecordingRow; showAgent: boolean; initiallyOpen: boolean }) {

  const [open, setOpen] = useState(initiallyOpen);
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) item.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  const segments = (row.transcript ?? []).filter((s) => s && typeof s.text === "string" && s.text.trim());
  const sold = /sale|sold/i.test(row.disposition ?? "");
  return (
    <li ref={item} className="overflow-hidden rounded-xl border border-primary/35 bg-black">
      <div className="flex items-stretch">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left hover:bg-primary/10">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"><Mic className="h-4 w-4" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            {showAgent ? `${row.agent_name ?? row.dialer_login ?? "Unknown seat"} · ` : ""}{clientOf(row)}
          </span>
          <span className="block truncate text-xs text-foreground/70">
            {when(row.call_started_at)} · {mmss(row.duration_seconds)}{row.disposition ? ` · ` : ""}
            {row.disposition ? <span className={sold ? "font-semibold text-emerald-400" : undefined}>{dispositionLabel(row.disposition)}</span> : null}
            {row.lead_phone10 ? ` · ${formatPhoneDisplay(row.lead_phone10)}` : ""}
            {/* the number comes before the source so a phone-width row still shows it (Sam 12-11) */}
            {row.source === "galaxy_dialer" ? <span className="hidden sm:inline"> · Galaxy Dialer</span> : ""}
          </span>
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-primary transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {row.lead_phone10 ? (
        <Link to={callBackHref(row.lead_phone10)} aria-label={`Call back ${clientOf(row)}`}
          className={cn("flex shrink-0 items-center gap-1.5 border-l border-primary/35 px-3 text-sm font-semibold hover:bg-primary/15",
            sold ? "bg-emerald-500/15 text-emerald-400" : "text-primary")}>
          <PhoneCall className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Call back</span>
        </Link>
      ) : null}
      </div>
      {open ? (
        <div className="space-y-3 border-t border-primary/25 px-3 py-3">
          <CallAudioPlayer callId={row.call_id} moments={drills.flatMap(drill => {
            const line = segments.find(s => segTime(s) && drill.pattern.test(s.text ?? ""));
            return line ? [{ t: segTime(line), label: drill.label }] : [];
          })} />
          {segments.length ? (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">Transcript</p>
              <ol className="max-h-80 space-y-1 overflow-y-auto pr-1 text-sm leading-relaxed">
                {segments.map((s, i) => (
                  // stable-key-allow:transcript lines are read-only and never re-ordered
                  <li key={i} className="flex gap-2">
                    <span className="w-10 shrink-0 tabular-nums text-xs text-primary/80">{segTime(s)}</span>
                    <span>{s.text}</span>
                  </li>
                ))}
              </ol>
              {row.numbers_hidden ? <p className="mt-1 text-xs text-foreground/60">Numbers are hidden (#) to protect the client.</p> : null}
            </div>
          ) : (
            <p className="text-sm text-foreground/70">Transcript is being written. It shows here within a few minutes.</p>
          )}
        </div>
      ) : null}
    </li>
  );
}
