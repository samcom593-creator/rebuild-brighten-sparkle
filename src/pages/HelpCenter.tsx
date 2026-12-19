// APEX Help Center + tracked support desk.
//
// Static FAQ + how-to library covering APEX's most-asked questions.
// Curated as code so we don't need a CMS round-trip. Easy to extend.

import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, ChevronDown, Search } from "lucide-react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { SupportDesk } from "@/components/support/SupportDesk";
import { cn } from "@/lib/utils";

interface FaqItem {
  q: string;
  a: string;
  category: string;
  links?: Array<{ label: string; to: string }>;
}

const FAQ: FaqItem[] = [
  // Getting Started
  { category: "Getting Started", q: "I just got hired. What's the very first thing I do?",
    a: "Open your next step on Home. If you need a license, start the licensing roadmap. If you are licensed, verify your NPN, complete your contracting profile, and agree on a coached field block with your manager.",
    links: [{ label: "Open my next step", to: "/dashboard" }, { label: "Licensing roadmap", to: "/get-licensed" }] },
  { category: "Getting Started", q: "Where do I find my carrier contracting links?",
    a: "Start with your contracting profile. The team uses your details to coordinate the MGN Agent Hub handoff and record verified carrier receipts.",
    links: [{ label: "Open contracting profile", to: "/dashboard/contracting-profile" }, { label: "Ask about a missing receipt", to: "/dashboard/help?tab=desk" }] },
  { category: "Getting Started", q: "What's the agent code on my profile?",
    a: "Your agent code is your internal identifier across recruiting, contracting, production, and reporting. It's on your profile.",
    links: [{ label: "Open my profile", to: "/dashboard/profile" }] },

  // Licensing
  { category: "Licensing", q: "How long does prelicensing take?",
    a: "Your pace depends on the course, your schedule, and your state’s requirements. The licensing roadmap gives you the next step.",
    links: [{ label: "Open licensing roadmap", to: "/get-licensed" }] },
  { category: "Licensing", q: "What states should I get licensed in first?",
    a: "Your resident state first (required). Then prioritize high-volume FE/IUL states: TX, FL, GA, NC, OH, AZ. We'll guide you on which carriers we're already appointed in." },
  { category: "Licensing", q: "Do I need to take continuing education (CE)?",
    a: "Yes. Each state sets its own CE hours, usually including ethics. Check your state's insurance department site before your renewal date. Want help finding it? Ask in Support Desk.",
    links: [{ label: "Ask in Support Desk", to: "/dashboard/help?tab=desk" }] },

  // Selling
  { category: "Selling", q: "What products do we sell most?",
    a: "Final Expense (FE) is our top volume. Then Whole Life, IUL, Term, Annuity, Mortgage Protection, and supplemental health. Your Book of Business lists every policy with its carrier.",
    links: [{ label: "Open Book of Business", to: "/dashboard/production" }] },
  { category: "Selling", q: "What's the right script for an inbound call?",
    a: "Use the Inbound script. It's on your Scripts page under Inbound: open, fact find, close. Run it every time. The scripts work.",
    links: [{ label: "Open Scripts", to: "/dashboard/scripts" }] },
  { category: "Selling", q: "How do I handle 'I need to talk to my spouse'?",
    a: "Don't lose them. The exact rebuttal is on your Scripts page under Objections. Frame it as locking in today's health rate, with a 30-day free look if they change their mind.",
    links: [{ label: "Open Scripts", to: "/dashboard/scripts" }] },
  { category: "Selling", q: "What if the carrier rejects my client?",
    a: "Most carriers we partner with have a 'Plan B' tier. Re-quote in the field using the carrier's underwriting matrix. If it's truly uninsurable, we have guaranteed-issue carriers." },

  // Commission + Payouts
  { category: "Commission + Payouts", q: "When do I get paid?",
    a: "Carrier-direct commissions follow the carrier’s payment schedule. Check Finances for recorded payment dates and reconcile any missing payment against your carrier statement.",
    links: [{ label: "Open commissions", to: "/dashboard/finances?tab=commissions" }] },
  { category: "Commission + Payouts", q: "What's a chargeback and how do I avoid them?",
    a: "If a policy lapses within the first 6-12 months, the carrier claws back the commission. To avoid: solid fact-finding + realistic budgeting + post-sale check-in calls at 30/60/90 days." },
  { category: "Commission + Payouts", q: "Where do I see my real numbers?",
    a: "Finances has your policies, commissions and payment dates. Book of Business keeps the production view, the Leaderboard shows today's board, and Home shows production for the dates you pick.",
    links: [{ label: "Open Finances", to: "/dashboard/finances" }, { label: "Open Book of Business", to: "/dashboard/production" }, { label: "Open Leaderboard", to: "/dashboard/leaderboard" }] },

  // Carriers
  { category: "Carriers", q: "How do I request a carrier contract?",
    a: "Complete your contracting profile. Contracting itself happens in each carrier's own portal, and your team checks off each carrier on your profile as it is done.",
    links: [{ label: "Open contracting profile", to: "/dashboard/contracting-profile" }] },
  { category: "Carriers", q: "Which carrier is best for diabetic clients?",
    a: "Review the carrier’s current underwriting guide with your manager before quoting. Use Support Desk if you need help locating the guide.",
    links: [{ label: "Open Support Desk", to: "/dashboard/help?tab=desk" }] },

  // Tools
  { category: "Tools", q: "How do I use the dialer?",
    a: "Open Galaxy Dialer from the menu. It runs inside Galaxy, so there is no second login. If it says your seat is not on, ask your manager to switch it on or tap Get a Dialer in My Leads.",
    links: [{ label: "Open Galaxy Dialer", to: "/dashboard/dialer" }, { label: "Open My Leads", to: "/dashboard/my-leads" }] },
  { category: "Tools", q: "How do I request a lead pack?",
    a: "Send a request with the pack and quantity you need. The team will confirm availability and tell you what happens next in Support Desk.",
    links: [{ label: "Request a lead pack", to: "/dashboard/help?tab=desk&topic=lead-packs" }] },
  { category: "Tools", q: "How do I share a Galaxy win on social?",
    a: "Open Wins & Awards. Every award poster has Save to Photos (or Download), ready to post. Your own plaques are in Award history, each with a share link.",
    links: [{ label: "Wins & Awards", to: "/dashboard/awards" }, { label: "Award history", to: "/dashboard/my-plaques" }] },

  // Brand + Culture
  { category: "Brand + Culture", q: "What's the Galaxy Standard?",
    a: "Hold the Standard. Average is the disease. The full brand voice script is on your Scripts page under Brand. We put the client's coverage first, every time.",
    links: [{ label: "Open Scripts", to: "/dashboard/scripts" }] },
  { category: "Brand + Culture", q: "I want to post content but I'm new — what's safe to say?",
    a: "Talk about what you're learning, who you're protecting, and what you're discovering about the industry. Avoid: client names, claim amounts, anything that could be construed as advice without a license, and lying about ratings. When in doubt: ask your manager." },
];

const CATEGORIES = Array.from(new Set(FAQ.map((f) => f.category)));

export default function HelpCenter() {
  usePageTitle("Help Center · Galaxy");
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") === "desk" ? "desk" : "faq";
  const isLeadPackRequest = searchParams.get("topic") === "lead-packs";
  const isCaseDesignRequest = searchParams.get("topic") === "case-design";
  const isBugReport = activeTab === "desk" && searchParams.get("topic") === "bug";
  const [search, setSearch] = useState("");
  const [activeCat, setActiveCat] = useState("All");

  const filtered = useMemo(() => {
    const lowered = search.trim().toLowerCase();
    return FAQ.filter((item) => {
      if (activeCat !== "All" && item.category !== activeCat) return false;
      return !lowered || [item.q, item.a, item.category].some((value) => value.toLowerCase().includes(lowered));
    });
  }, [search, activeCat]);

  const showDesk = () => {
    if (activeTab !== "desk" || isBugReport) setSearchParams({ tab: "desk" });
  };

  return (
    <div className="page-enter mx-auto w-full max-w-5xl space-y-6 px-4 pb-24 pt-2 sm:px-6">
      <PageHeader title={isBugReport ? "Report a bug" : activeTab === "desk" ? "Support Desk" : "Help Center"} tone="cool" accent="cyan"
        viewControls={
          <div className="flex flex-wrap gap-2" role="group" aria-label="Help views">
            <Button type="button" variant={activeTab === "faq" ? "default" : "outline"}
              aria-pressed={activeTab === "faq"} onClick={() => setSearchParams({})}>Find an answer</Button>
            <Button type="button" variant={activeTab === "desk" && !isBugReport ? "default" : "outline"}
              aria-pressed={activeTab === "desk" && !isBugReport} onClick={showDesk}>Support Desk</Button>
            <Button type="button" variant={isBugReport ? "default" : "outline"}
              aria-pressed={isBugReport} onClick={() => setSearchParams({ tab: "desk", topic: "bug" })}>Report a bug</Button>
          </div>
        }
      />
      {activeTab === "desk" ? <SupportDesk key={searchParams.get("topic") ?? "general"} leadPackRequest={isLeadPackRequest} caseDesignRequest={isCaseDesignRequest} bugReport={isBugReport} /> : (
        <>
        <Link to="/dashboard/resources" className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-primary/50 bg-primary/10 px-4 py-3 font-semibold hover:bg-primary/20">
          Newest answers and the training videos are in Resources. Start there. <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
        </Link>
        <div className="grid gap-5 md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)] md:gap-8">
          <div className="galaxy-card h-fit space-y-2 border p-3 sm:p-4">
            <label className="block text-sm font-semibold" htmlFor="help-topic">Topic</label>
            <select id="help-topic" value={activeCat} onChange={(event) => setActiveCat(event.target.value)}
              className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3">
              <option value="All">All topics</option>
              {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
            </select>
          </div>
          <section aria-label="Answers" className="galaxy-card min-w-0 space-y-4 border p-3 sm:p-4">
            <label className="block space-y-2 text-sm font-semibold" htmlFor="help-search">
              <span>What do you need help with?</span>
              <span className="relative block">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input id="help-search" type="search" placeholder="Search answers" value={search}
                  onChange={(event) => setSearch(event.target.value)} className="min-h-11 pl-9" />
              </span>
            </label>
            {filtered.length ? (
              <div className="divide-y divide-border border-y border-border">
                {filtered.map((item) => (
                  <details key={item.q} className="group">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 text-left font-semibold hover:text-primary [&::-webkit-details-marker]:hidden">
                      {item.q} <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden />
                    </summary>
                    <div className="space-y-2 pb-4 text-sm leading-relaxed text-muted-foreground">
                      <p>{item.a}</p>
                      {item.links && <div className="flex flex-wrap gap-x-5 gap-y-1">{item.links.map(({ label, to }) => (
                        <Link key={label} to={to} className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-primary hover:underline">
                          {label} <ArrowRight className="h-4 w-4" aria-hidden />
                        </Link>
                      ))}</div>}
                    </div>
                  </details>
                ))}
              </div>
            ) : <p role="status" className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No answers match this search.</p>}
            <Button type="button" variant="outline" className={cn("min-h-11", !filtered.length && "border-primary/60")} onClick={showDesk}>
              Open a support request <ArrowRight className="ml-2 h-4 w-4" aria-hidden />
            </Button>
          </section>
        </div>
        </>
      )}
    </div>
  );
}
