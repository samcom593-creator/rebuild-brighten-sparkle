import { Link } from "react-router-dom";
import { ArrowRight, BookOpenCheck } from "lucide-react";

/** Home strip that sends every question to Resources first (Sam 2026-12-09). */
export function ResourcesLink() {
  return (
    <Link to="/dashboard/resources" data-testid="home-resources-link"
      className="flex min-h-14 items-center justify-between gap-3 rounded-lg border border-primary/40 bg-card px-4 py-3 transition-colors hover:border-primary hover:bg-primary/10 focus-visible:shadow-[var(--apex-focus-ring)]">
      <span className="flex min-w-0 items-center gap-3">
        <BookOpenCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0">
          <span className="block font-semibold">Got a question? It's answered in Resources.</span>
          <span className="block text-sm text-muted-foreground">Leads, flips, getting paid, licensing, contracts. Search it in one tap.</span>
        </span>
      </span>
      <ArrowRight className="h-5 w-5 shrink-0 text-primary" aria-hidden />
    </Link>
  );
}
