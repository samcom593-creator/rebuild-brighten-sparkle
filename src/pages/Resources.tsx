// Resources: one page that answers the questions agents ask, then the videos (Sam 2026-12-09:
// "every single question you have to ask is within resources"). Before this, /dashboard/resources
// redirected to the Training page's Videos tab, so the menu's Resources item lit up Training and there
// was nothing to search.
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, ChevronDown, Search } from "lucide-react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { VideoLibraryTab } from "@/components/training/VideoLibraryTab";
import { RESOURCE_TOPICS, searchResourceAnswers } from "@/lib/resourceAnswers";
import { cn } from "@/lib/utils";

const QUICK = [
  { label: "Home", to: "/dashboard" },
  { label: "My Leads", to: "/dashboard/my-leads" },
  { label: "Flip a deal", to: "/dashboard/agent-pipeline" },
  { label: "Get licensed", to: "/get-licensed" },
  { label: "Finances", to: "/dashboard/finances" },
];

export default function Resources() {
  usePageTitle("Resources");
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState<string | null>(null);
  const matches = useMemo(() => {
    const found = searchResourceAnswers(query);
    return topic && !query.trim() ? found.filter((a) => a.topic === topic) : found;
  }, [query, topic]);

  return (
    <div className="page-enter mx-auto w-full max-w-5xl space-y-8 px-4 pb-24 pt-2 sm:px-6">
      <PageHeader title="Resources" accent="primary"
        subtitle="Every answer is here. Search it before you ask." />

      <nav aria-label="Quick links" className="flex flex-wrap gap-2">
        {QUICK.map((q) => (
          <Button key={q.to} asChild variant="outline" className="min-h-11">
            <Link to={q.to}>{q.label}</Link>
          </Button>
        ))}
      </nav>

      <section aria-labelledby="resource-answers-title" className="space-y-4">
        <h2 id="resource-answers-title" className="text-lg font-bold">Answers</h2>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="search" aria-label="Search answers" placeholder="Search: leads, flip, paid, Ethos, license…"
            className="min-h-12 pl-9 text-base" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {!query.trim() && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Topics">
            {[null, ...RESOURCE_TOPICS].map((t) => (
              <Button key={t ?? "all"} type="button" size="sm" variant={topic === t ? "default" : "outline"}
                aria-pressed={topic === t} className="min-h-10" onClick={() => setTopic(t)}>{t ?? "All"}</Button>
            ))}
          </div>
        )}
        <div className="divide-y divide-border rounded-lg border border-border bg-card px-4" data-testid="resource-answers">
          {matches.length === 0 ? (
            <p className="py-6 text-sm">
              Nothing matches that. <Link className="font-semibold text-primary underline" to="/dashboard/help?tab=desk">Ask in Support Desk</Link> and it gets added here.
            </p>
          ) : matches.map((item) => (
            <details key={item.q} className="group" data-testid="resource-answer">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 text-left font-semibold hover:text-primary [&::-webkit-details-marker]:hidden">
                {item.q}
                <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <div className="space-y-3 pb-4">
                <p className="text-sm leading-relaxed">{item.a}</p>
                <div className="flex flex-wrap gap-2">
                  {item.links.map((l, i) => (
                    <Button key={l.to} asChild size="sm" variant={i === 0 ? "default" : "outline"} className={cn("min-h-10")}>
                      {l.external
                        ? <a href={l.to}>{l.label} <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden /></a>
                        : <Link to={l.to}>{l.label} <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden /></Link>}
                    </Button>
                  ))}
                </div>
              </div>
            </details>
          ))}
        </div>
      </section>

      <section aria-labelledby="resource-videos-title" className="space-y-4">
        <h2 id="resource-videos-title" className="text-lg font-bold">Videos</h2>
        <VideoLibraryTab onOpenTab={(tab) => navigate(`/dashboard/training/library?tab=${tab}`)} />
      </section>
    </div>
  );
}
