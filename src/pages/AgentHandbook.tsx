// AgentHandbook: static reference book for every Galaxy agent. Sectioned, searchable, scannable.
// Reached from Resources ("Start here") so it is never an orphan route.

import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  BookOpen, Search, ChevronRight, Shield, DollarSign, Phone, Users,
  GraduationCap, Star, Award, Crown, type LucideIcon,
} from "lucide-react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

interface Section {
  key: string;
  title: string;
  icon: LucideIcon;
  body: string;
  links?: { label: string; to: string }[];
}

// Copy pass 2026-12-19 (directive 2): no comp or advance mechanics, no strike penalties or termination steps, and
// no invented income targets. Conduct expectations stay, stated as the standard we hold. My Strikes is still its
// own page for the rare agent who needs it.
const SECTIONS: Section[] = [
  {
    key: "mission", title: "The Galaxy Mission", icon: Crown,
    body: `We build the highest-standard insurance agency in America. Carrier-direct, client-first, agent-owned. Every agent who walks in here gets the same shot, wherever they came from. "Hold the Standard. Average is the disease." is not a slogan. It's how we work.`,
  },
  {
    key: "code", title: "Code of Conduct", icon: Shield,
    body: `1) We only sell a product the client needs.
2) We tell the truth about every carrier's rating, premium, and terms.
3) We run the underwriting check on every app.
4) We beat competitors with better service, never by trashing them.
5) We treat every client like they are our mother.
6) We treat every agent on our team like our brother.
7) When we mess up, we own it first.

This is the standard every Galaxy agent holds.`,
  },
  {
    key: "paid", title: "How You Get Paid", icon: DollarSign,
    body: `The carrier pays your commission on its own schedule. Your policies, recorded commissions and payment dates are on Finances.

Protect what you earn: fact-find properly, set a premium the client can keep paying, and check in with them at 30, 60 and 90 days.`,
    links: [{ label: "Open Finances", to: "/dashboard/finances" }],
  },
  {
    key: "selling", title: "How We Sell", icon: Phone,
    body: `The Galaxy Sales Method has 4 steps:

1) OPEN: Reset the call. "Hey {first_name}, this is {your_name} returning your call about the protection request. The reason I'm reaching out is to walk you through your options."

2) FACT-FIND: 5 questions. Existing coverage, age/DOB, major health conditions (heart/stroke/cancer/diabetes/COPD), tobacco, height/weight.

3) PRESENT: Two options that fit budget AND health. Present coverage first, then price.

4) CLOSE: Confirm the client wants to proceed, review the application together, and collect payment authorization through the carrier's approved process. Explain what still needs to happen. Verify the effective date and any conditions with the carrier before telling the client coverage is active.`,
    links: [{ label: "Open Sales Scripts", to: "/dashboard/scripts" }],
  },
  {
    key: "leads", title: "Lead Sources + Dialer", icon: Users,
    body: `Open My Leads for your assigned leads, calling availability, and follow-ups. Dial from Galaxy Dialer in the menu. If your seat is not on, use Get a Dialer in My Leads and track the request in Support Desk.

Work your due follow-ups and record each outcome. If you expected an assignment and it is missing, open a ticket in Support Desk so the team can trace it.

Get your manager's approval before buying leads from a third-party broker.`,
    links: [{ label: "Open My Leads", to: "/dashboard/my-leads" }, { label: "Open Support Desk", to: "/dashboard/help?tab=desk" }],
  },
  {
    key: "recruiting", title: "Building Your Team", icon: Star,
    body: `Every agent on this platform is an entrepreneur, and the fastest way to grow this business is building your own team.

How:
1) Reach out to 10 qualified prospects a day (use Recruiting in Scripts)
2) Run the Interview Frame: why now, income goal, license speed
3) Walk them through prelicensing
4) Send your join link. They sign up under you and get their login the same day.`,
    links: [{ label: "Grow my team", to: "/dashboard/grow" }, { label: "Submit a Referral", to: "/dashboard/referrals/new" }, { label: "Open Recruiting Scripts", to: "/dashboard/scripts" }],
  },
  {
    key: "licensing", title: "License Maintenance", icon: GraduationCap,
    body: `Your state asks you to:
• Keep an active resident license
• Complete continuing education (CE) by your state's deadline, usually including ethics
• Update the carrier when you move states
• Report any disciplinary action to Galaxy compliance right away

A current license keeps your contracts open and you writing business. We can help you renew. Check your profile for your license status.`,
    links: [{ label: "Check Your License Status", to: "/dashboard/profile" }],
  },
  {
    key: "growth", title: "Your Growth Path", icon: Award,
    body: `Producer: master inbound calls and close consistently.
Builder: bring on your first writers and master interviewing.
Manager: train a team that produces and keep them winning.
Agency Owner: lead an agency of your own.

Open Wins & Awards to see every milestone you've hit.`,
    links: [{ label: "Open Wins & Awards", to: "/dashboard/awards" }],
  },
];

const READ_MINUTES_PER_SECTION = 3;

export default function AgentHandbook() {
  usePageTitle("Agent Handbook · Galaxy");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const chapter = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    chapter.current?.focus({ preventScroll: true });
    chapter.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [active]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter((s) =>
      s.title.toLowerCase().includes(q) || s.body.toLowerCase().includes(q)
    );
  }, [search]);

  const totalChapters = SECTIONS.length;
  const readMinutes = totalChapters * READ_MINUTES_PER_SECTION;
  const section = SECTIONS.find((s) => s.key === active);

  const openChapter = (key: string) => {
    setActive(key);
    if (key === active) chapter.current?.focus();
    setOpened((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  return (
    <div className="page-enter px-4 sm:px-6 pb-24 space-y-5">
      <PageHeader
        eyebrow="Resources"
        eyebrowIcon={<BookOpen className="h-3 w-3" />}
        title="Agent Handbook"
        subtitle="Every Galaxy agent's reference book. Mission · Code · Getting paid · Selling · Team building · Growth path."
        actions={<Badge variant="outline" className="text-11">{SECTIONS.length} chapters</Badge>}
      />

      <div className="relative overflow-hidden rounded-3xl border border-amber-500/25 bg-gradient-to-br from-black via-black to-amber-950 text-white shadow-[0_0_48px_-12px_hsl(168_70%_45%/0.25)]">
        <div className="absolute -top-24 -right-24 h-72 w-72 rounded-full bg-amber-500/15 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-emerald-500/10 blur-3xl pointer-events-none" />
        <div className="relative p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75 animate-ping" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" />
              </span>
              <p className="text-[12px] uppercase tracking-[0.32em] font-bold text-amber-300">HANDBOOK · LIVE</p>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <p className="text-[11px] uppercase tracking-widest text-white/40 mb-1">TOTAL CHAPTERS</p>
              <p className="text-[28px] leading-none font-black tabular-nums text-white">{totalChapters}</p>
              <p className="text-[11px] text-white/40 tabular-nums">cover-to-cover</p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-widest text-white/40 mb-1">READ TIME</p>
              <p className="text-[28px] leading-none font-black tabular-nums text-white">{readMinutes}<span className="text-[14px] text-white/70"> min</span></p>
              <p className="text-[11px] text-white/40 tabular-nums">est. full read</p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-widest text-white/70 mb-1">OPENED</p>
              <p className="text-[28px] leading-none font-black tabular-nums text-white">{opened.size}<span className="text-[14px] text-white/70">/{totalChapters}</span></p>
              <p className="text-[11px] text-white/40 tabular-nums">this session</p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-widest text-white/40 mb-1">LAST OPENED</p>
              <p className="text-[16px] leading-tight font-black text-white truncate">{section?.title ?? "Handbook"}</p>
              <p className="text-[11px] text-white/70 tabular-nums">{section ? "active chapter" : "pick one to start"}</p>
            </div>
          </div>
        </div>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
        <Input
          aria-label="Search the handbook"
          placeholder="Search the handbook…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Left: section list */}
        <div className="min-w-0 space-y-2">
          {filtered.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={active === s.key}
              aria-controls="handbook-chapter"
              onClick={() => openChapter(s.key)}
              className={`w-full text-left p-3 rounded-lg border transition-base flex items-center gap-3 ${
                active === s.key
                  ? "border-amber-500 bg-amber-500/10"
                  : "border-border hover:bg-muted/30"
              }`}
            >
              <s.icon className="h-4 w-4 text-amber-500 shrink-0" />
              <span className="text-13 font-medium flex-1 truncate">{s.title}</span>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            </button>
          ))}
          {filtered.length === 0 && (
            <Card><CardContent className="p-6 text-center text-13 text-muted-foreground">Nothing matches "{search}" yet. Try a shorter phrase or browse the full handbook.</CardContent></Card>
          )}
        </div>

        {/* Right: chapter body */}
        <div className="min-w-0 lg:col-span-2">
          <Card className="min-h-[400px]">
            <CardContent className="p-5">
              <div id="handbook-chapter" ref={chapter} tabIndex={-1} role="region" aria-label={section?.title ?? "Handbook chapter"} className="scroll-mt-20 scroll-mb-20 lg:scroll-m-4">
                {section ? (
                  <div>
                    <div className="mb-3 flex items-center gap-2">
                      <section.icon className="h-5 w-5 text-amber-500" aria-hidden />
                      <h2 className="text-16 font-bold">{section.title}</h2>
                    </div>
                    <p className="whitespace-pre-line break-words text-13 leading-relaxed text-foreground/85">{section.body}</p>
                    {section.links && <div className="mt-4 flex flex-wrap gap-3">{section.links.map((link) => (
                      <Link key={link.to} to={link.to} className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm font-medium hover:bg-muted">{link.label}</Link>
                    ))}</div>}
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center py-12 text-center">
                    <BookOpen className="mb-3 h-8 w-8 text-amber-500" aria-hidden />
                    <p className="text-15 font-bold">Pick a chapter</p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
