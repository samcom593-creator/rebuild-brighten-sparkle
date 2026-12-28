import { useState } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { personInitials } from "@/lib/personInitials";
import { formatPostedAP, type TeamBoardRow } from "@/lib/leaderboardBoard";
import { cn } from "@/lib/utils";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Gold, silver and bronze as small accents only, from the tokens the board rows already use. */
const MEDAL_VAR: Record<number, string> = { 1: "--amber", 2: "--silver", 3: "--bronze" };
/** The DOM stays in place order one, two, three; CSS order puts second left, first middle, third right. */
const PLACE_ORDER: Record<number, string> = { 1: "order-2", 2: "order-1", 3: "order-3" };
/** The taller the block, the higher the place: first is the tallest. */
const BLOCK_HEIGHT: Record<number, string> = { 1: "h-16", 2: "h-12", 3: "h-9" };

function PodiumFace({ row, medal }: { row: TeamBoardRow; medal: string }) {
  const [broken, setBroken] = useState(false);
  const ring = { borderColor: `hsl(var(${medal}))`, boxShadow: `0 0 0 3px hsl(var(${medal}) / .14)` };
  if (row.avatarUrl && !broken) {
    // The ring belongs on the round photo itself: on the wrapper it drew a square glow and left the photo's
    // border in the default colour.
    return (
      <span className="relative inline-flex rounded-full">
        <img
          src={row.avatarUrl}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-12 w-12 rounded-full border-2 object-cover sm:h-14 sm:w-14"
          style={ring}
        />
        <PlaceBadge rank={row.rank} medal={medal} />
      </span>
    );
  }
  return (
    <span
      className="relative inline-flex h-12 w-12 items-center justify-center rounded-full border-2 bg-muted text-sm font-semibold text-muted-foreground sm:h-14 sm:w-14"
      style={ring}
      aria-hidden="true"
    >
      {personInitials(row.name, "—")}
      <PlaceBadge rank={row.rank} medal={medal} />
    </span>
  );
}

/** The place number: the one other accent a place gets, in its medal colour. */
function PlaceBadge({ rank, medal }: { rank: number; medal: string }) {
  return (
    <span
      className="absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-full border bg-card px-1.5 text-[13px] font-bold leading-5 tabular-nums"
      style={{ borderColor: `hsl(var(${medal}))`, color: `hsl(var(${medal}))` }}
    >
      <span className="sr-only">Place </span>
      {rank}
    </span>
  );
}

/**
 * The top three of the sales board, read from the same sorted rows the list under it shows:
 * the same name format (a dash when no name is on file) and the same figure (posted AP in the
 * format the rows use). Tapping a place does exactly what tapping that row does: the row's
 * name opens the agent profile when the viewer may read it, and does nothing when it may not.
 * Fewer than three ranked rows shows only the places that exist; no rows renders nothing.
 */
export function Podium({ rows }: { rows: TeamBoardRow[] }) {
  const reduceMotion = useReducedMotion();
  const places = rows
    .filter((row) => row.rank >= 1 && row.rank <= 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 3);
  if (places.length === 0) return null;
  return (
    <section aria-label="Top three" className="px-1">
      <ol className="flex items-end justify-center gap-2 sm:gap-4">
        {places.map((row) => {
          const medal = MEDAL_VAR[row.rank] ?? "--amber";
          const linkable = row.readable && row.agentId !== null && UUID.test(row.agentId);
          const body = (
            <>
              <PodiumFace row={row} medal={medal} />
              <span className="mt-4 block w-full truncate text-center text-[13px] font-semibold leading-4 text-foreground">
                {row.name ?? "—"}
              </span>
              <span className="mt-0.5 block text-center text-sm font-bold leading-5 tabular-nums text-foreground">
                {formatPostedAP(row.ap)}
                <small className="ml-0.5 text-[13px] font-normal text-muted-foreground"> AP</small>
              </span>
              <motion.span
                aria-hidden="true"
                className={cn("mt-2 block w-full rounded-t-lg", BLOCK_HEIGHT[row.rank] ?? "h-9")}
                style={{
                  transformOrigin: "bottom",
                  background: `linear-gradient(180deg, hsl(var(${medal}) / .5), hsl(var(${medal}) / .16))`,
                  borderTop: `2px solid hsl(var(${medal}))`,
                }}
                initial={reduceMotion ? false : { scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{ duration: 0.5, ease: "easeOut" }}
              />
            </>
          );
          const shell = cn(
            "flex min-w-0 flex-1 flex-col items-center pb-0 pt-1 text-center",
            linkable && "rounded-xl focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)] hover:bg-muted/40",
          );
          return (
            <li key={row.agentKey} className={cn("flex min-w-0 flex-1 list-none", PLACE_ORDER[row.rank] ?? "order-3")}>
              {linkable ? (
                <Link to={`/dashboard/profile?agentId=${encodeURIComponent(row.agentId as string)}`} className={shell}>
                  {body}
                </Link>
              ) : (
                <div className={shell}>{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
