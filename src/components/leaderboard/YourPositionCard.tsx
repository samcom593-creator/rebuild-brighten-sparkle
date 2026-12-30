import { formatPostedAP, type TeamBoardRow } from "@/lib/leaderboardBoard";

/** The name exactly the way the rows write it: a dash when no name is on file. */
const rowName = (row: TeamBoardRow) => row.name ?? "—";

/**
 * Where the signed-in viewer stands on this board, computed only from the rows already on the
 * page: their rank of N, and the distance in the value the board sorts by (posted AP) to the
 * person directly above them, or their lead over second when they are first. When the viewer
 * has no row on this board, this renders nothing.
 */
export function YourPositionCard({ rows }: { rows: TeamBoardRow[] }) {
  const total = rows.length;
  const viewer = rows.find((row) => row.isViewer);
  if (!viewer) return null;
  const above = rows.find((row) => row.rank === viewer.rank - 1);
  const second = rows.find((row) => row.rank === 2);
  return (
    <aside
      aria-label="Your position"
      data-viewer-rank={viewer.rank}
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl border border-border bg-card px-4 py-2.5 text-sm"
    >
      <span className="font-semibold text-foreground">
        You are <span className="tabular-nums">#{viewer.rank.toLocaleString("en-US")}</span>
        <span className="text-muted-foreground"> of {total.toLocaleString("en-US")}</span>
      </span>
      {viewer.rank === 1 ? (
        second ? (
          <span className="text-muted-foreground">
            You lead {rowName(second)} by{" "}
            <span className="font-semibold tabular-nums text-foreground">
              {formatPostedAP(viewer.ap - second.ap)}
            </span>
            .
          </span>
        ) : (
          <span className="text-muted-foreground">You lead the board.</span>
        )
      ) : above ? (
        <span className="text-muted-foreground">
          <span className="font-semibold tabular-nums text-foreground">
            {formatPostedAP(above.ap - viewer.ap)}
          </span>{" "}
          behind {rowName(above)}.
        </span>
      ) : null}
    </aside>
  );
}
