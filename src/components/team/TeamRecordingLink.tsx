import { Mic } from "lucide-react";

export function TeamRecordingLink({ agentId, compact = false }: { agentId: string; compact?: boolean }) {
  return <a aria-label="Record check-in" href={`/dashboard/team-recording?person=${encodeURIComponent(agentId)}`} target="_blank" rel="noopener noreferrer"
    className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted">
    <Mic className="size-4" aria-hidden />{compact ? <><span className="sm:hidden">Record</span><span className="hidden sm:inline">Record check-in</span></> : "Record check-in"}
  </a>;
}
