import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Headphones } from "lucide-react";
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { dispositionLabel } from "@/lib/readymodeDispositions";

const readymodeLogs = "https://apexfinancial.readymode.com/+CCS%20Reports/call_log";
const callTime = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix",
});

interface RecordingRow {
  call_id: string;
  call_started_at: string;
  disposition: string | null;
  duration_seconds: number | null;
  ready_in_galaxy: boolean;
  ready_in_readymode: boolean;
}

export function MyCallRecordings() {
  const { user, isLoading } = useAuth();
  const [publishedOnly, setPublishedOnly] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  // Sam 12-08: no walls of rows. The newest eight show; the rest are one tap away.
  const [showAll, setShowAll] = useState(false);
  const recordings = useQuery({
    queryKey: ["my-readymode-recordings", user?.id, publishedOnly],
    enabled: !!user && !isLoading,
    staleTime: 30_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<{ linked: boolean; calls: RecordingRow[] }>(
        "my_readymode_recordings", { p_published_only: publishedOnly },
      );
      if (error || !data) throw error ?? new Error("Missing recording list");
      return data;
    },
  });
  return (
    <GlassCard className="space-y-3 p-4" aria-label="My call recordings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold"><Headphones className="h-4 w-4" aria-hidden /> My call recordings</h2>
          <p className="text-sm text-muted-foreground">Your Readymode calls · Arizona time</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><Link to="/dashboard/recordings">Review my recordings</Link></Button>
          <Button asChild variant="outline" size="sm">
          <a href={readymodeLogs} target="_blank" rel="noopener noreferrer">Open Readymode Call Logs <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden /></a>
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={publishedOnly ? "outline" : "default"} aria-pressed={!publishedOnly} onClick={() => setPublishedOnly(false)}>Recent calls</Button>
        <Button size="sm" variant={publishedOnly ? "default" : "outline"} aria-pressed={publishedOnly} onClick={() => setPublishedOnly(true)}>Playable in Galaxy</Button>
      </div>
      {recordings.isPending && <p role="status" className="text-sm text-muted-foreground">Loading your calls…</p>}
      {recordings.isError && <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">Your recordings could not be checked.</p>
        <Button size="sm" variant="outline" onClick={() => void recordings.refetch()}>Retry</Button>
      </div>}
      {recordings.data && !recordings.data.linked && <p className="text-sm text-muted-foreground">Galaxy has no Readymode login linked to this account. You can still open Readymode Call Logs with your dialer login.</p>}
      {recordings.data?.linked && recordings.data.calls.length === 0 && <p className="text-sm text-muted-foreground">{publishedOnly ? "No private Galaxy recordings are available for this account. Check Readymode Call Logs for the originals." : "No Call Logs have been imported for this account yet."}</p>}
      <ul className="divide-y divide-border" aria-label="Calls from your linked Readymode account">
        {(showAll ? recordings.data?.calls : recordings.data?.calls.slice(0, 8))?.map((call) => (
          <li key={call.call_id} className="py-2.5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span>{dispositionLabel(call.disposition)} · {callTime.format(new Date(call.call_started_at))}</span>
              <span className="text-muted-foreground">{call.duration_seconds != null && call.duration_seconds >= 0 && `${Math.floor(call.duration_seconds / 60)}m ${call.duration_seconds % 60}s · `}
                {call.ready_in_galaxy ? "Private copy available" : call.ready_in_readymode ? "Readymode recording link" : "No recording linked"}
              </span>
            </div>
            {call.ready_in_galaxy && (
              playing === call.call_id
                ? <div className="pt-1.5"><CallAudioPlayer callId={call.call_id} compact /></div>
                : <Button size="sm" variant="ghost" className="mt-1" onClick={() => setPlaying(call.call_id)}>Open recording</Button>
            )}
          </li>
        ))}
      </ul>
      {!showAll && (recordings.data?.calls.length ?? 0) > 8 && (
        <Button size="sm" variant="outline" onClick={() => setShowAll(true)}>Show all {recordings.data?.calls.length} calls</Button>
      )}
    </GlassCard>
  );
}
