// The Command Center: one screen that answers four questions in ten seconds —
// what is working right now, what is waiting on the owner, what shipped, what
// is stuck. Everything on screen comes from the row's brand and payload; the
// screen's code never knows whose it is.
import { useMemo, type CSSProperties } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { DecisionCard } from "@/components/command-center/DecisionCard";
import { MediaSection } from "@/components/command-center/MediaSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { resolveBrand } from "@/config/brand";
import { useCommandCenter } from "@/hooks/command-center/useCommandCenter";
import type { CcAgent, CcAgentState, CcModule, CcRoom, CcRow, CcShipped } from "@/lib/command-center/types";

const STALE_AFTER_MS = 20 * 60_000;

// The row's accent, or the site's own primary. Text uses it mixed with the text color, so any brand
// color stays readable on light and dark.
const ACCENT = "var(--cc-accent, hsl(var(--primary)))";
const ACCENT_TEXT = `color-mix(in srgb, ${ACCENT} 40%, hsl(var(--foreground)))`;
const ACCENT_SURFACE: CSSProperties = {
  color: ACCENT_TEXT,
  borderColor: `color-mix(in srgb, ${ACCENT} 40%, transparent)`,
  backgroundColor: `color-mix(in srgb, ${ACCENT} 10%, transparent)`,
};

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
const STATE_VARIANT: Record<CcAgentState, "secondary" | "outline" | "destructive"> = {
  working: "outline",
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
  const className = "flex min-h-[76px] flex-col justify-start rounded-lg border bg-card p-2 text-left";
  const body = (
    <>
      <div className="text-2xl font-bold tabular-nums" style={{ color: value > 0 ? ACCENT_TEXT : undefined }}>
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
            {/* The site's own success color, not the brand's: a red brand must not make "Working" look like "Stuck". */}
            <Badge variant={STATE_VARIANT[agent.state]} className={agent.state === "working" ? "border-success/40 bg-success/10 text-success" : undefined}>
              {STATE_WORD[agent.state]}
            </Badge>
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

// "2026-12-28" is a calendar day, not an instant: read it as local so it never slips to the day before.
function formatDay(when: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(when);
  if (!parts) return when;
  return new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function DecisionsSection({ row, onAnswer }: { row: CcRow; onAnswer: (cardId: string, answer: string) => Promise<void> }) {
  const cards = row.payload?.cards ?? [];
  if (cards.length === 0) return <p className="text-sm text-muted-foreground">Nothing is waiting on you.</p>;
  return (
    <div className="space-y-2">
      {cards.map((card) => (
        <DecisionCard key={card.id} card={card} answer={row.answers?.[card.id]} canAnswer={row.can_answer} onAnswer={onAnswer} />
      ))}
    </div>
  );
}

function ShippedSection({ items }: { items: CcShipped[] }) {
  const newest = [...items].sort((a, b) => b.when.localeCompare(a.when));
  if (newest.length === 0) return <p className="text-sm text-muted-foreground">Nothing shipped yet.</p>;
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {newest.map((item, index) => (
        <li key={`${item.when}-${item.title}-${index}`} className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm">
          <span className="w-12 shrink-0 text-muted-foreground tabular-nums">{formatDay(item.when)}</span>
          <span className="min-w-0 flex-1 break-words">{item.title}</span>
          {item.proof_url?.startsWith("https://") && (
            <a
              href={item.proof_url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Proof: ${item.title}`}
              className="inline-flex min-h-11 shrink-0 items-center font-medium underline underline-offset-4"
            >
              Proof
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

function RoomTiles({ rooms }: { rooms: CcRoom[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {rooms.map((room) => (
        <Link key={`${room.label}-${room.path}`} to={room.path} className="flex min-h-14 items-center rounded-lg border bg-card p-3 text-sm font-semibold">
          {room.label}
        </Link>
      ))}
    </div>
  );
}

export default function CommandCenterPage() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const demo = searchParams.get("demo") === "1";
  const { data: row, isLoading, isError, refetch, answer } = useCommandCenter(slug, demo);
  const now = Date.now();
  const has = (module: CcModule) => Boolean(row && row.modules.includes(module));

  // A leader's row without a short name falls back to its own platform name, never the house brand.
  const brand = resolveBrand({
    brandingMode: row?.brand?.brandingMode,
    overrides: { platformName: row?.brand?.platformName, shortName: row?.brand?.shortName || row?.brand?.platformName },
  });
  // A white-label row with no name yet shows the plain title instead of the house brand resolveBrand() falls back to.
  const unnamed = brand.brandingMode === "white_label" && !row?.brand?.shortName && !row?.brand?.platformName;
  const title = unnamed ? "Command Center" : `${brand.shortName} Command Center`;
  const counts = row?.payload?.counts;
  // The published count is up to 5 minutes old; an answer given here counts at once.
  const waitingOnYou = row?.payload?.cards?.filter((card) => !row.answers?.[card.id]).length ?? counts?.waiting_on_you ?? 0;
  // Rooms are this site's own pages, never an outside address.
  const rooms = (row?.payload?.rooms ?? []).filter((room) => /^\/(?!\/)/.test(room.path));

  const stale = Boolean(row && now - new Date(row.updated_at).getTime() > STALE_AFTER_MS);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4" style={{ "--cc-accent": row?.brand?.accent } as CSSProperties}>
      {demo && (
        <div className="rounded-md border px-3 py-2 text-sm font-medium" style={ACCENT_SURFACE}>Sample data</div>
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
        <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading">
          <div className="h-7 w-3/5 motion-safe:animate-pulse rounded-lg bg-muted" />
          <div className="grid grid-cols-4 gap-2">
            <div className="h-[76px] motion-safe:animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] motion-safe:animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] motion-safe:animate-pulse rounded-lg bg-muted" />
            <div className="h-[76px] motion-safe:animate-pulse rounded-lg bg-muted" />
          </div>
          <div className="h-24 motion-safe:animate-pulse rounded-lg bg-muted" />
        </div>
      ) : !row ? (
        <Card>
          <CardContent className="p-6 text-center text-sm">No command center is set up for this account yet.</CardContent>
        </Card>
      ) : (
        <>
          <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h1 className="!text-2xl font-bold">{title}</h1>
            {stale ? (
              <span className="text-sm text-amber-600 dark:text-amber-400">Not updating: last update {formatAgo(row.updated_at, now)}</span>
            ) : (
              <span className="text-sm text-muted-foreground">Updated {formatAgo(row.updated_at, now)}</span>
            )}
          </header>

          <div className="grid grid-cols-4 gap-2">
            <Tile label="Working now" value={counts?.working ?? 0} target={has("agents") ? "cc-agents" : undefined} />
            <Tile label="Waiting on you" value={waitingOnYou} target={has("decisions") ? "cc-decisions" : undefined} />
            <Tile label="Shipped today" value={counts?.shipped_today ?? 0} target={has("shipped") ? "cc-shipped" : undefined} />
            <Tile label="Stuck" value={counts?.stuck ?? 0} target={has("agents") ? "cc-agents" : undefined} />
          </div>

          {has("decisions") && (
            <section id="cc-decisions" className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Waiting on you</h2>
              <DecisionsSection row={row} onAnswer={answer} />
            </section>
          )}

          {has("agents") && (
            <section id="cc-agents" className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Agents</h2>
              <AgentsSection row={row} now={now} />
            </section>
          )}

          {has("shipped") && (
            <section id="cc-shipped" className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Shipped</h2>
              <ShippedSection items={row.payload?.shipped ?? []} />
            </section>
          )}

          {has("rooms") && rooms.length > 0 && (
            <section id="cc-rooms" className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Rooms</h2>
              <RoomTiles rooms={rooms} />
            </section>
          )}

          {has("media") && <MediaSection media={row.payload?.media} />}
        </>
      )}
    </div>
  );
}
