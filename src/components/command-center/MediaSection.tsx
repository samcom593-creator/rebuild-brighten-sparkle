// The Media room of the Command Center: the tools the workforce can use, grouped by
// the job they do, and the pieces it can make. Both lists come from the payload.
import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CcPayload, CcPiece, CcTool } from "@/lib/command-center/types";

/** Tools under the job they do, in the order the payload lists them. */
function toolsByJob(tools: CcTool[]): [string, CcTool[]][] {
  const jobs = new Map<string, CcTool[]>();
  for (const tool of tools) {
    const group = jobs.get(tool.job);
    if (group) group.push(tool);
    else jobs.set(tool.job, [tool]);
  }
  return [...jobs];
}

function Toolbox({ tools }: { tools: CcTool[] }) {
  const jobs = useMemo(() => toolsByJob(tools), [tools]);
  return (
    <div className="divide-y rounded-lg border bg-card">
      {jobs.map(([job, group]) => (
        // Closed until tapped: the full list is far longer than a phone screen.
        <details key={job} className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1 break-words">{job}</span>
            <span className="font-normal text-muted-foreground tabular-nums">{group.length}</span>
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-180" />
          </summary>
          <ul className="divide-y border-t">
            {group.map((tool, index) => (
              <li key={`${tool.name}-${index}`} className="px-3 py-2 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words font-medium">{tool.name}</span>
                  <Badge variant="outline" className="shrink-0">{tool.cost}</Badge>
                </div>
                <p className="mt-1 break-words text-muted-foreground">{tool.used_for}</p>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}

function Pieces({ pieces }: { pieces: CcPiece[] }) {
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {pieces.map((piece, index) => (
        <li key={`${piece.name}-${index}`} className="px-3 py-2 text-sm">
          <div className="flex items-start justify-between gap-2">
            <span className="min-w-0 break-words font-medium">{piece.name}</span>
            <Badge
              variant={piece.status === "Ready" ? "outline" : "secondary"}
              className={piece.status === "Ready" ? "shrink-0 border-success/40 bg-success/10 text-success" : "shrink-0"}
            >
              {piece.status}
            </Badge>
          </div>
          {piece.proves && <p className="mt-1 break-words text-muted-foreground">Proves: {piece.proves}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Nothing at all when the payload has neither list, so an older row shows no empty heading. */
export function MediaSection({ media }: { media: CcPayload["media"] }) {
  const tools = media?.toolbox ?? [];
  const pieces = media?.pieces ?? [];
  if (tools.length === 0 && pieces.length === 0) return null;
  return (
    <section id="cc-media" className="space-y-2">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Media</h2>
      {tools.length > 0 && (
        <div className="space-y-2">
          <h3 className="!text-sm font-semibold">Toolbox</h3>
          <Toolbox tools={tools} />
        </div>
      )}
      {pieces.length > 0 && (
        <div className="space-y-2">
          <h3 className="!text-sm font-semibold">Pieces</h3>
          <Pieces pieces={pieces} />
        </div>
      )}
    </section>
  );
}
