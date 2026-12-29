// The Command Center: one screen that answers four questions in ten seconds —
// what is working right now, what is waiting on the owner, what shipped, what
// is stuck. Everything on screen comes from the row's brand and payload; the
// screen's code never knows whose it is.
import { useMemo, type CSSProperties } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { resolveBrand } from "@/config/brand";
import { useCommandCenter } from "@/hooks/command-center/useCommandCenter";
import type { CcAgent, CcAgentState, CcModule, CcRow } from "@/lib/command-center/types";

const STALE_AFTER_MS = 20 * 60_000;

function formatAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return "just now";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "just now";
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

const STATE_ORDER: Record<CcAgentState, number> = { stuck: 0, working: 1, waiting: 2, done: 3 };
const STATE_WORD: Record<CcAgentState, string> = { working: "Working", waiting: "Waiting", done: "Done", stuck: "Stuck" };
const STATE_VARIANT: Record<CcAgentState, "default" | "secondary" | "outline" | "destructive"> = {
  working: "default",
  waiting: "secondary",
  done: "outline",
  stuck: "destructive",
};

// stuck, working, waiting, then the ten newest done — never anyone's fault,
// just what needs the owner next.
function orderedAgents(agents: CcAgent[]): CcAgent[] {
  const done = agents.filter((a) => a.state === "done").sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  const rest = agents
    .filter((a) => a.state !== "done")
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.updated_at < b.updated_at ? -1 : 1));
  return [...rest, ...done.slice(0, 10)];
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ block: "start" });
}

function Tile({ label, value, target }: { label: string; value: number; target?: string }) {
  const className = "min-h-[76px] rounded-lg border bg-card p-2 text-left";
  const body = (
    <>
      <div className="text-2xl font-bold tabular-nums" style={{ color: value > 0 ? "var(--cc-accent, hsl(var(--primary)))" : undefined }}>
        {value}
      </div>
      <div className="text-[11px] leading-tight text-muted-foreground">{label}</div>
    </>
  );
  // No section to open: a plain box, so nothing looks tappable and does nothing.
  if (!target) return <div className={className}>{body}</div>;
  return (
    <button type="button" onClick={() => scrollToSection(target)} className={className}>
      {body}
    </button>
  );
}

function AgentsSection({ row, now }: { row: CcRow; now: number }) {
  const agents = useMemo(() => orderedAgents(row.payload?.agents ?? []), [row.payload?.agents]);
  if (agents.length === 0) return <p className="text-sm text-muted-foreground">Nothing running.</p>;
  return (
    <div className="space-y-2">
      {agents.map((agent, index) => (
        <div key={`${agent.title}-${index}`} className="rounded-lg border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{agent.title}</span>
            <Badge variant={STATE_VARIANT[agent.state]}>{STATE_WORD[agent.state]}</Badge>
            <Badge variant="outline">{agent.engine}</Badge>
          </div>
          <div className="mt-1 text-sm text-muted-foreground">
            {agent.progress} · {formatAgo(agent.updated_at, now)}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function CommandCenterPage() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const demo = searchParams.get("demo") === "1";
  const { data: row, isLoading, isError, refetch } = useCommandCenter(slug, demo);
  const now = Date.now();
  const has = (module: CcModule) => Boolean(row && row.modules.includes(module));

  // A leader's row without a short name falls back to its own platform name, never the house brand.
  const brand = resolveBrand({
    brandingMode: row?.brand?.brandingMode,
    overrides: { platformName: row?.brand?.platformName, shortName: row?.brand?.shortName || row?.brand?.platformName },
  });
  const counts = row?.payload?.counts;

  const stale = Boolean(row && now - new Date(row.updated_at).getTime() > STALE_AFTER_MS);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4" style={{ "--cc-accent": row?.brand?.accent } as CSSProperties}>
      {demo && (
        <div className="rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium">Sample data</div>
      )}

      {isError && !row ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 p-6">
            <p className="text-sm">Could not load. Try again.</p>
            <Button type="button" className="h-11" onClick={() => void refetch()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="h-16 animate-pulse rounded-lg bg-muted" />
          <div className="grid grid-cols-4 gap-2">
            <div className="h-[76px] animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] animate-pulse rounded-lg bg-muted" />
          </div>
          <div className="h-24 animate-pulse rounded-lg bg-muted" />
        </div>
      ) : !row ? (
        <Card>
          <CardContent className="p-6 text-center text-sm">No command center is set up for this account yet.</CardContent>
        </Card>
      ) : (
        <>
          <header className="flex items-baseline justify-between gap-2">
            <h1 className="text-xl font-bold">{brand.shortName} Command Center</h1>
            {stale ? (
              <span className="text-sm text-amber-600 dark:text-amber-400">Not updating: last update {formatAgo(row.updated_at, now)}</span>
            ) : (
              <span className="text-sm text-muted-foreground">Updated {formatAgo(row.updated_at, now)}</span>
            )}
          </header>

          <div className="grid grid-cols-4 gap-2">
            <Tile label="Working now" value={counts?.working ?? 0} target={has("agents") ? "cc-agents" : undefined} />
            <Tile label="Waiting on you" value={counts?.waiting_on_you ?? 0} target={has("decisions") ? "cc-decisions" : undefined} />
            <Tile label="Shipped today" value={counts?.shipped_today ?? 0} target={has("shipped") ? "cc-shipped" : undefined} />
            <Tile label="Stuck" value={counts?.stuck ?? 0} target={has("agents") ? "cc-agents" : undefined} />
          </div>

          {has("agents") && (
            <section id="cc-agents" className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Agents</h2>
              <AgentsSection row={row} now={now} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
