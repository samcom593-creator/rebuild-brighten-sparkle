import { lazy, Suspense, useState, type ReactNode } from "react";
import { Award, Flag, Network, Trophy } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

const PersonalPace = lazy(() => import("./PersonalPace"));

/** `lead` is the date chip: on phones it sits in the same scrolling row as the four links. */
export function CompetitionNav({ lead }: { lead?: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const { pathname, search } = useLocation();
  const map = pathname === "/dashboard/team" && new URLSearchParams(search).get("view") === "map";
  return <div className="galaxy-circuit">
    <div className="galaxy-circuit__row">
    {lead}
    <nav aria-label="Galaxy competition" className="galaxy-circuit__bar">
      <button type="button" aria-expanded={expanded} aria-controls="galaxy-personal-pace" onClick={() => setExpanded(!expanded)}><Flag />My pace</button>
      <Link to="/dashboard/leaderboard?window=week" aria-current={pathname === "/dashboard/leaderboard" ? "page" : undefined}><Trophy />Standings</Link>
      <Link to="/dashboard/team?view=map" aria-current={map ? "page" : undefined}><Network />Team map</Link>
      <Link to="/dashboard/awards?period=weekly" aria-current={pathname === "/dashboard/awards" ? "page" : undefined}><Award />Awards</Link>
    </nav>
    </div>
    <div id="galaxy-personal-pace" hidden={!expanded}>{expanded &&
      <Suspense fallback={<p role="status">Loading your pace…</p>}><PersonalPace /></Suspense>}</div>
  </div>;
}
