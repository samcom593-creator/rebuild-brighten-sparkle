import { Link } from "react-router-dom";
import { ArrowUpRight, Trophy } from "lucide-react";
import { LeadTrainingOwnerLink } from "@/components/leads/LeadTrainingCheckIn";
import "./home-game.css";

/** Owner Home shortcuts. Wraps on desktop; one sideways row of chips at 640px and below (home-game.css). */
export function OwnerShortcutChips({ onReviewHires, onOperations }: { onReviewHires: () => void; onOperations: () => void }) {
  return (
    <nav aria-label="Production actions" className="galaxy-home-chips flex flex-wrap items-center gap-x-5">
      <Link to="/dashboard/leaderboard" className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
        <Trophy className="size-4" aria-hidden /> Top Producers
      </Link>
      <button type="button" onClick={onReviewHires} className="min-h-11 text-left text-sm font-semibold hover:underline">
        Review new hires
      </button>
      <Link to="/dashboard/onboarding-master" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
        Master onboarding <ArrowUpRight className="h-4 w-4" aria-hidden />
      </Link>
      <LeadTrainingOwnerLink />
      <button type="button" onClick={onOperations} className="min-h-11 text-left text-sm font-semibold text-foreground hover:underline">
        Meeting attendance and leads
      </button>
    </nav>
  );
}
