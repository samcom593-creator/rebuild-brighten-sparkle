import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useCallAudioAvailability } from "@/hooks/useCallAudioAvailability";
import { looseSupabase } from "@/lib/looseSupabase";
import { momentsFrom, seekCall, toSeconds } from "@/lib/callAudio";
import { Button } from "@/components/ui/button";
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { GradeBreakdown } from "./GradeBreakdown";
import type { ComponentProps } from "react";

type Rubric = ComponentProps<typeof GradeBreakdown>;
interface Grade {
  overall_score: number | null;
  summary: string | null;
  coaching_notes: string | null;
  improvements: string[] | null;
  key_quotes: unknown;
  objection_moments: Array<{ t: string; objection: string }> | null;
  scores: Rubric["scores"];
  score_reasons: Rubric["reasons"];
  script_score: number | null;
  script_followed: string | null;
  script_steps: Rubric["steps"];
}
interface Segment { t?: string; s?: number; text?: string; sp?: string }
interface Detail { transcript: Segment[] | null; numbers_hidden: boolean }

function Retry({ onClick, message }: { onClick: () => void; message: string }) {
  return <p role="alert" className="text-sm">{message} <Button size="sm" variant="outline" onClick={onClick}>Retry</Button></p>;
}

export function RecordingBreakdown({ callId, scope }: { callId: string; scope: string }) {
  const { user } = useAuth();
  const availability = useCallAudioAvailability(callId, true);
  const detail = useQuery({
    queryKey: ["recording-transcript", user?.id, scope, callId],
    enabled: !!user,
    gcTime: 0,
    meta: { silent: true },
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Detail[]>("search_call_recordings", {
        p_view: scope, p_call_id: callId, p_limit: 1, p_include_transcript: true,
      });
      if (error) throw error;
      return data?.[0] ?? null;
    },
    refetchInterval: q => q.state.data && q.state.data.transcript == null ? 15_000 : false,
  });
  const grade = useQuery({
    queryKey: ["recording-coaching", user?.id, scope, callId],
    enabled: !!user && !!detail.data,
    gcTime: 0,
    meta: { silent: true },
    queryFn: async () => {
      // The training view enforces its own coaching permissions.
      const { data, error } = await looseSupabase.from<Grade>("v_call_training")
        .select("overall_score,summary,coaching_notes,improvements,key_quotes,objection_moments,scores,score_reasons,script_score,script_followed,script_steps")
        .eq("call_id", callId).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
    refetchInterval: q => q.state.data === null ? 60_000 : false,
  });
  const segments = Array.isArray(detail.data?.transcript)
    ? detail.data.transcript.filter(s => typeof s?.text === "string" && s.text.trim()) : [];
  const moments = [...momentsFrom(grade.data?.key_quotes), ...momentsFrom(grade.data?.objection_moments?.map(m => ({ t: m.t, label: m.objection })))];
  return <div className="space-y-4 border-t border-primary/25 px-3 py-3">
    <CallAudioPlayer callId={callId} moments={moments} />
    <section aria-label="Transcript" className="space-y-1">
      <h3 className="text-sm font-semibold">Transcript</h3>
      {detail.isError ? <Retry message="The transcript could not load." onClick={() => void detail.refetch()} />
        : detail.isPending ? <p role="status" className="text-sm">Loading transcript…</p>
        : !segments.length ? <p className="text-sm text-muted-foreground">{detail.data?.transcript == null ? "No transcript is available yet." : "No speech was transcribed."}</p>
        : <ol className="max-h-80 space-y-1 overflow-y-auto pr-1 text-sm leading-relaxed">
          {segments.map((s, index) => {
            const seconds = toSeconds(s.t) ?? (typeof s.s === "number" && Number.isFinite(s.s) && s.s >= 0 ? Math.floor(s.s) : null);
            const stamp = seconds == null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
            // stable-key-allow:immutable transcript in source order
            return <li key={index} className="flex gap-2">
              {stamp && (availability.data === true
                ? <button type="button" className="self-start font-mono text-primary underline" aria-label={`Play excerpt at ${stamp}`} onClick={() => seekCall(callId, stamp)}>{stamp}</button>
                : <span className="font-mono text-muted-foreground">{stamp}</span>)}
              <span>{s.sp === "agent" || s.sp === "client" ? <strong className="capitalize">{s.sp} </strong> : null}{s.text}</span>
            </li>;
          })}
        </ol>}
      {segments.length > 0 && detail.data?.numbers_hidden && <p className="text-xs text-muted-foreground">Numbers are hidden (#) to protect the client.</p>}
    </section>
    {detail.data && <section aria-label="Coaching breakdown" className="space-y-2 text-sm">
      <h3 className="font-semibold">Coaching breakdown{grade.data?.overall_score != null && ` · ${grade.data.overall_score}/100`}</h3>
      {grade.isError ? <Retry message="The coaching breakdown could not load." onClick={() => void grade.refetch()} />
        : grade.isPending ? <p role="status">Checking for a call review…</p>
        : grade.data ? <>
          {grade.data.summary && <p>{grade.data.summary}</p>}
          <GradeBreakdown callId={callId} scores={grade.data.scores} reasons={grade.data.score_reasons}
            scriptScore={grade.data.script_score} scriptFollowed={grade.data.script_followed} steps={grade.data.script_steps} />
          {grade.data.coaching_notes && <p><strong>Coaching note</strong> {grade.data.coaching_notes}</p>}
          {!!grade.data.improvements?.length && <><h4 className="font-semibold">What to practice</h4>
            <ul className="list-disc pl-5">{grade.data.improvements.map(item => <li key={item}>{item}</li>)}</ul></>}
        </> : <p className="text-muted-foreground">No coaching review is available for this call yet.</p>}
    </section>}
  </div>;
}
