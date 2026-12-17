import { useEffect, useState } from "react";
import { useInfiniteQuery, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, Mic, PhoneCall, Search, Users } from "lucide-react";
import { looseSupabase } from "@/lib/looseSupabase";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { RecordingBreakdown } from "@/components/calltraining/RecordingBreakdown";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { useCanReviewTeamRecordings } from "@/hooks/useCanReviewTeamRecordings";
import { formatPhoneDisplay } from "@/lib/phone";
import { callBackHref } from "@/lib/galaxyDialPad";

type View = "mine" | "team";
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
  audio_published: boolean;
  lead_last_name: string | null;
  /** Ten digits, or null when there is no number or it is do-not-call. */
  lead_phone10: string | null;
}

const clientOf = (r: RecordingRow) => [r.lead_first_name, r.lead_last_name].map(v => v?.trim()).filter(v => v && v.toLowerCase() !== "unknown").join(" ") || "Client";

const PAGE = 60;

interface Cursor { started: string | null; id: string }
const lengths = [
  { label: "Any length", min: null, max: null },
  { label: "Under 1 minute", min: null, max: 59 },
  { label: "1 to under 5 minutes", min: 60, max: 299 },
  { label: "5 to under 15 minutes", min: 300, max: 899 },
  { label: "15 to under 30 minutes", min: 900, max: 1799 },
  { label: "30 minutes or longer", min: 1800, max: null },
];
const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" }) : "";
export default function CallRecordings() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const canReviewTeam = useCanReviewTeamRecordings();
  const requestedTeam = params.get("view") === "team";
  const view: View = canReviewTeam && requestedTeam ? "team" : "mine";
  const requestedSeat = (params.get("seat") ?? "").toLowerCase();
  const seat = view === "team" && /^[a-z0-9_.-]{1,64}$/.test(requestedSeat) ? requestedSeat : null;
  const recordingScope = seat ? `team:${seat}` : view;
  usePageTitle(view === "team" ? "Team recordings" : "My recordings");
  const [search, setSearch] = useState("");
  const target = params.get("call");
  const [term, setTerm] = useState("");
  const [from, setFrom] = useState("");
  const [through, setThrough] = useState("");
  const [length, setLength] = useState(0);
  const [minMinutes, setMinMinutes] = useState("");
  const [maxMinutes, setMaxMinutes] = useState("");
  const custom = length === lengths.length;
  const min = custom ? (minMinutes === "" ? null : Math.ceil(Number(minMinutes) * 60)) : lengths[length].min;
  const max = custom ? (maxMinutes === "" ? null : Math.floor(Number(maxMinutes) * 60)) : lengths[length].max;
  const invalidLength = !target && ([min, max].some(n => n != null && (!Number.isSafeInteger(n) || n < 0 || n > 2147483647))
    || (min != null && max != null && min > max));
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const invalidDates = !target && !!from && !!through && from > through;
  const filters = target ? { p_call_id: target } : {
    p_from: from || null, p_through: through || null, p_search: term || null,
    p_min_seconds: min, p_max_seconds: max,
  };
  const filtered = Boolean(from || through || search.trim() || length);
  const clearFilters = () => {
    setSearch(""); setTerm(""); setFrom(""); setThrough(""); setLength(0); setMinMinutes(""); setMaxMinutes("");
  };
  const q = useInfiniteQuery<RecordingRow[], Error, InfiniteData<RecordingRow[]>, QueryKey, Cursor | null>({
    queryKey: ["call-recordings", user?.id, recordingScope, filters],
    enabled: !!user && !invalidDates && !invalidLength,
    gcTime: 0,
    meta: { silent: true },
    refetchInterval: query => !target && !through && !term && (query.state.data?.pages.length ?? 0) <= 1 ? 15_000 : false,
    initialPageParam: null as Cursor | null,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await looseSupabase.rpc<RecordingRow[]>("search_call_recordings", {
        p_view: recordingScope, p_limit: target ? 1 : PAGE, ...filters,
        p_before: pageParam?.started ?? null, p_before_id: pageParam?.id ?? null,
      });
      if (error) throw error;
      return data ?? [];
    },
    getNextPageParam: last => {
      const end = last[last.length - 1];
      return !target && end && last.length === PAGE ? { started: end.call_started_at, id: end.call_id } : undefined;
    },
  });
  const rows = q.data?.pages.flat() ?? [];

  return (
    <div className="space-y-4 call-recordings">
      <PageHeader
        tone="hot"
        icon={view === "team" ? <Users className="h-5 w-5" aria-hidden /> : <Mic className="h-5 w-5" aria-hidden />}
        eyebrow="Learn"
        title={view === "team" ? "Team recordings" : "My recordings"}
        subtitle="Find a call by date or length. Open it to listen, jump to a transcript line, or review coaching."
      />
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Recordings" className="flex rounded-lg border border-primary/40 bg-black p-0.5">
          {(canReviewTeam ? (["mine", "team"] as View[]) : (["mine"] as View[])).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} type="button"
              onClick={() => setParams(v === "team" ? { view: "team" } : {}, { replace: true })}
              className={cn("rounded-md px-3 py-1.5 text-sm font-semibold transition-colors",
                view === v ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:text-foreground")}>
              {v === "team" ? "Team" : "Mine"}
            </button>
          ))}
        </div>
        {!target && <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-primary" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={view === "team" ? "Agent, client, phone, result" : "Client, phone, result"}
            className="border-primary/40 bg-black pl-8" aria-label="Search recordings" />
        </div>}
      </div>

      {target ? <Button type="button" variant="outline" onClick={() => {
        const next = new URLSearchParams(params); next.delete("call"); next.delete("at"); setParams(next);
      }}>Browse recordings</Button> : <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">From (Arizona)
          <Input type="date" value={from} max={through || undefined} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">Through (Arizona)
          <Input type="date" value={through} min={from || undefined} onChange={e => setThrough(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">Call length
          <select value={length} onChange={e => setLength(Number(e.target.value))}
            className="h-10 rounded-md border border-input bg-background px-3">
            {lengths.map((option, i) => <option key={option.label} value={i}>{option.label}</option>)}
            <option value={lengths.length}>Custom length</option>
          </select>
        </label>
        {custom && <>
          <label className="grid gap-1 text-sm">Minimum minutes
            <Input type="number" min="0" step="any" className="w-32" value={minMinutes} onChange={e => setMinMinutes(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">Maximum minutes
            <Input type="number" min="0" step="any" className="w-32" value={maxMinutes} onChange={e => setMaxMinutes(e.target.value)} />
          </label>
        </>}
        {filtered && <Button type="button" variant="ghost" onClick={clearFilters}>Clear filters</Button>}
      </div>}

      {seat ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Recordings for <strong>{seat}</strong></span>
          <Link to="/dashboard/recordings?view=team" className="font-semibold text-primary">All team recordings</Link>
        </div>
      ) : null}

      {invalidDates ? <p role="alert">Choose an end date on or after the start date.</p> : invalidLength ? <p role="alert">Enter a valid call length range, with the minimum at or below the maximum.</p> : q.isPending ? (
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
          {target ? "This recording is unavailable for this account." : filtered ? "No recordings match these filters." : seat ? "No recordings for this seat yet." : view === "team"
            ? "No team recordings yet. Calls show here a few minutes after they end."
            : <>No recordings yet. Calls on the <Link to="/dashboard/dialer" className="font-semibold text-primary underline-offset-2 hover:underline">Galaxy Dialer</Link> show here a few minutes after they end.</>}
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => <RecordingItem key={r.call_id} row={r} scope={recordingScope} initiallyOpen={r.call_id === target} showAgent={view === "team"} />)}
        </ul>
      )}

      {q.hasNextPage && !invalidDates && !invalidLength && !target ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? "Loading…" : "Older calls"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RecordingItem({ row, scope, showAgent, initiallyOpen }: { row: RecordingRow; scope: string; showAgent: boolean; initiallyOpen: boolean }) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? initiallyOpen;
  const sold = /sale|sold/i.test(row.disposition ?? "");
  return (
    <li className="overflow-hidden rounded-xl border border-primary/35 bg-black">
      <div className="flex items-stretch">
      <button type="button" onClick={() => setExpanded(!open)} aria-expanded={open}
        className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left hover:bg-primary/10">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"><Mic className="h-4 w-4" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            {showAgent ? `${row.agent_name ?? row.dialer_login ?? "Unknown seat"} · ` : ""}{clientOf(row)}
          </span>
          <span className="block truncate text-xs text-foreground/70">
            {when(row.call_started_at)}{row.duration_seconds != null && ` · ${mmss(row.duration_seconds)}`}{row.audio_published === false && " · Preparing audio"}{row.disposition ? ` · ` : ""}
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
      {open && <RecordingBreakdown callId={row.call_id} scope={scope} />}
    </li>
  );
}
