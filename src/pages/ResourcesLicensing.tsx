import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useAuth } from "@/hooks/useAuth";
import { motion } from "framer-motion";
import {
  FileText,
  GraduationCap,
  Headphones,
  BookOpen,
  ArrowLeft,
  ArrowRight,
  Sparkles,
  Award,
  ClipboardCheck,
  LogIn,
} from "lucide-react";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { Badge } from "@/components/ui/badge";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

/**
 * ResourcesLicensing: the public doorway to the Galaxy training library.
 *
 * Everything here opens inside a Galaxy account (/dashboard/training/*), so a signed-out visitor is told that up
 * front and every button says "Sign in" and returns them to the exact item after login (Login reads state.from).
 *
 * 2026-12-19: this page used to carry a hand-harvested copy of the recordings (13 cards, frozen on 2026-07-01, every
 * card opening the same tab), presenter counts that did not add up, and an "Updated weekly" line that was false.
 * Recordings are now one entry that opens the live library, which is the only list kept current.
 */

const librarySearch = (query: string) =>
  `${TRAINING_ROUTES.home}?tab=library&q=${encodeURIComponent(query)}`;

type Course = {
  title: string;
  presenter: string;
  role: string;
  category: string;
  description: string;
  url: string;
};

const COURSES: Course[] = [
  {
    title: "Galaxy Financial Release Course",
    presenter: "Galaxy Training Team",
    role: "Recorded Curriculum",
    category: "Core Curriculum",
    description: "The recorded curriculum that takes you from training into your first sales.",
    url: `${TRAINING_ROUTES.home}/course/r-mqv77rk9`,
  },
  {
    title: "Galaxy Onboarding Course",
    presenter: "Sam",
    role: "Agency Owner",
    category: "Onboarding",
    description: "Start here. Gets you comfortable with the Galaxy script and sales process.",
    url: `${TRAINING_ROUTES.home}/course/r-mpyl24wi`,
  },
  {
    title: "Vet Training Course",
    presenter: "Obi",
    role: "Senior Producer",
    category: "Core Curriculum",
    description: "The recorded live training. Watch, take notes, practice.",
    url: `${TRAINING_ROUTES.home}/course/r-mrja87o1`,
  },
];

type LibraryItem = { title: string; subtitle: string; url: string };

const PDFS: LibraryItem[] = [
  {
    title: "The Long Game",
    subtitle: "How residual income works in life insurance.",
    url: librarySearch("The Long Game"),
  },
  {
    title: "Galaxy Agent Playbook",
    subtitle: "The official Galaxy playbook: onboarding, daily activity, and the systems that drive production.",
    url: librarySearch("Agent Playbook"),
  },
  {
    title: "Needs Analysis Quiz",
    subtitle: "A quick client needs-analysis quiz to find the right coverage before you present.",
    url: librarySearch("Needs Analysis Quiz"),
  },
];

const SCRIPTS: LibraryItem[] = [
  {
    title: "Galaxy Script 3.0: Senior Benefits",
    subtitle: "The current Senior State Benefits phone script, intro through the close.",
    url: librarySearch("Senior Benefits"),
  },
  {
    title: "Galaxy Script: Veterans (VA Benefits)",
    subtitle: "Veteran burial-coverage opener and full call flow for VA-benefit prospects.",
    url: librarySearch("Veterans"),
  },
];

const RECORDINGS_URL = `${TRAINING_ROUTES.home}?tab=recordings`;

const QUICK_LINKS: LibraryItem[] = [
  {
    title: "Galaxy Dialer",
    subtitle: "Pick your lead type and start dialing. No second login.",
    url: "/dashboard/dialer",
  },
  {
    title: "Galaxy training",
    subtitle: "Find your course, field guide, and training library.",
    url: "/training",
  },
];

/** Login returns a signed-in person to state.from (src/lib/loginReturn.ts), so a signed-out click lands on the item. */
function loginStateFor(url: string) {
  const [pathname, search = ""] = url.split("?");
  return { from: { pathname, search: search ? `?${search}` : "" } };
}

/**
 * Every destination on this page sits behind sign-in. Signed in: a plain in-app link. Signed out: an honest
 * "Sign in" link that comes back to the same item, instead of a button that silently bounces to /login.
 */
function ResourceLink({ to, signedOut, className, children }: { to: string; signedOut: boolean; className?: string; children: ReactNode }) {
  if (signedOut) return <Link to="/login" state={loginStateFor(to)} className={className}>{children}</Link>;
  return <Link to={to} className={className}>{children}</Link>;
}

function SectionHeader({
  icon: Icon,
  title,
  count,
  subtitle,
}: {
  icon: typeof BookOpen;
  title: string;
  count?: number;
  subtitle: string;
}) {
  return (
    <div className="flex items-start gap-3 mb-4">
      <div className="w-10 h-10 rounded-lg bg-primary/15 flex items-center justify-center flex-shrink-0">
        <Icon className="h-5 w-5 text-primary" />
      </div>
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-bold">{title}</h2>
          {count !== undefined && (
            <Badge variant="secondary" className="text-xs">
              {count}
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>
    </div>
  );
}

const CARD = "p-4 rounded-lg bg-muted/40 border border-border/60 hover:border-primary/40 transition-colors flex flex-col group";

export default function ResourcesLicensing() {
  usePageTitle("Galaxy Resources · Training + Licensing");
  const { user, isLoading } = useAuth();
  const signedOut = !isLoading && !user;
  const open = (label: string) => (signedOut ? "Sign in to open" : label);

  return (
    <div className="min-h-screen bg-background py-8 px-4">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,hsl(var(--primary)/0.08)_0%,transparent_50%)] pointer-events-none" />

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="w-full max-w-6xl mx-auto relative z-10"
      >
        {/* Header */}
        <div className="mb-8">
          <Link
            to={user ? "/dashboard" : "/"}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors mb-4"
          >
            <ArrowLeft className="h-4 w-4" />
            {user ? "Back to your dashboard" : "Back to home"}
          </Link>

          <div className="flex items-center gap-2 mb-4">
            <GalaxyLogo className="h-12 w-auto" />
          </div>

          <div className="flex items-center gap-2 mb-3">
            <Badge variant="outline" className="text-xs">
              <Sparkles className="h-3 w-3 mr-1" />
              Training + licensing
            </Badge>
          </div>

          <h1 className="text-3xl md:text-5xl font-bold mb-3">
            Everything you need,{" "}
            <span className="gradient-text">in one place.</span>
          </h1>
          <p className="text-lg text-muted-foreground max-w-3xl">
            Courses, scripts, PDFs, and recorded trainings for Galaxy agents.
          </p>
        </div>

        {signedOut && (
          <GlassCard className="p-5 md:p-6 mb-6 border border-primary/30">
            <p className="font-semibold">These open inside your Galaxy account.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Sign in and you land right on the one you picked. Not on the team yet? Your licensing steps are the place to start.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <GradientButton asChild className="text-sm">
                <Link to="/login">
                  <LogIn className="h-4 w-4 mr-2" />
                  Sign in
                </Link>
              </GradientButton>
              <GradientButton asChild variant="outline" className="text-sm">
                <Link to="/get-licensed">
                  <GraduationCap className="h-4 w-4 mr-2" />
                  Licensing steps
                </Link>
              </GradientButton>
            </div>
          </GlassCard>
        )}

        {/* Courses */}
        <GlassCard className="p-6 md:p-8 mb-6">
          <SectionHeader
            icon={GraduationCap}
            title="Courses"
            count={COURSES.length}
            subtitle="Core curriculum and onboarding."
          />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {COURSES.map((course) => (
              <div
                key={course.title}
                className="p-4 rounded-lg bg-muted/40 border border-border/60 flex flex-col"
              >
                <div className="flex items-center gap-2 mb-2">
                  <Badge variant="secondary" className="text-[11px] uppercase tracking-wide">
                    {course.category}
                  </Badge>
                </div>
                <h3 className="font-bold text-base mb-1">{course.title}</h3>
                <p className="text-xs text-primary/90 mb-3">
                  with {course.presenter} · {course.role}
                </p>
                <p className="text-sm text-muted-foreground mb-4 flex-1">
                  {course.description}
                </p>
                <GradientButton asChild variant="outline" className="mt-auto w-full text-sm">
                  <ResourceLink to={course.url} signedOut={signedOut}>
                    <GraduationCap className="h-4 w-4 mr-2" />
                    {signedOut ? "Sign in to start" : "Start Course"}
                  </ResourceLink>
                </GradientButton>
              </div>
            ))}
          </div>
        </GlassCard>

        {/* PDFs */}
        <GlassCard className="p-6 md:p-8 mb-6">
          <SectionHeader
            icon={FileText}
            title="PDFs"
            count={PDFS.length}
            subtitle="The playbook and client-facing tools."
          />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {PDFS.map((pdf) => (
              <ResourceLink key={pdf.title} to={pdf.url} signedOut={signedOut} className={CARD}>
                <div className="flex items-center gap-2 mb-2">
                  <Badge variant="secondary" className="text-[11px]">
                    PDF
                  </Badge>
                </div>
                <h3 className="font-bold text-base mb-1">{pdf.title}</h3>
                <p className="text-sm text-muted-foreground mb-4 flex-1">
                  {pdf.subtitle}
                </p>
                <div className="text-sm text-primary flex items-center gap-1 group-hover:gap-2 transition-all">
                  {open("Open in the library")} <ArrowRight className="h-3 w-3" />
                </div>
              </ResourceLink>
            ))}
          </div>
        </GlassCard>

        {/* Scripts / Guides */}
        <GlassCard className="p-6 md:p-8 mb-6">
          <SectionHeader
            icon={ClipboardCheck}
            title="Scripts & Guides"
            count={SCRIPTS.length}
            subtitle="Intro through the close: Senior and Veteran call flows."
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {SCRIPTS.map((script) => (
              <ResourceLink key={script.title} to={script.url} signedOut={signedOut} className={CARD}>
                <div className="flex items-center gap-2 mb-2">
                  <Badge variant="secondary" className="text-[11px]">
                    GUIDE
                  </Badge>
                </div>
                <h3 className="font-bold text-base mb-1">{script.title}</h3>
                <p className="text-sm text-muted-foreground mb-4 flex-1">
                  {script.subtitle}
                </p>
                <div className="text-sm text-primary flex items-center gap-1 group-hover:gap-2 transition-all">
                  {open("Open in the library")} <ArrowRight className="h-3 w-3" />
                </div>
              </ResourceLink>
            ))}
          </div>
        </GlassCard>

        {/* Recorded trainings: one entry into the live library, never a hand-copied list. */}
        <GlassCard className="p-6 md:p-8 mb-6">
          <SectionHeader
            icon={Headphones}
            title="Recorded trainings"
            subtitle="Hear it straight from the people closing business."
          />
          <ResourceLink to={RECORDINGS_URL} signedOut={signedOut} className={CARD}>
            <h3 className="font-bold text-base mb-1">Recorded closes and objection handling</h3>
            <p className="text-sm text-muted-foreground mb-4">
              From the training team and top producers, in your training library.
            </p>
            <div className="text-sm text-primary flex items-center gap-1 group-hover:gap-2 transition-all">
              {open("Open recordings")} <ArrowRight className="h-3 w-3" />
            </div>
          </ResourceLink>
        </GlassCard>

        {/* Quick Links */}
        <GlassCard className="p-6 md:p-8 mb-6">
          <SectionHeader
            icon={Award}
            title="Quick Links"
            count={QUICK_LINKS.length}
            subtitle="Where agents go next."
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {QUICK_LINKS.map((link) => {
              // /training is public; only the dashboard destinations need a sign-in.
              const needsSignIn = signedOut && link.url.startsWith("/dashboard");
              return (
                <ResourceLink
                  key={link.title}
                  to={link.url}
                  signedOut={needsSignIn}
                  className="p-4 rounded-lg bg-muted/40 border border-border/60 hover:border-primary/40 transition-colors flex items-center justify-between group"
                >
                  <div>
                    <div className="font-bold text-sm">{link.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {needsSignIn ? "Sign in to open." : link.subtitle}
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-primary group-hover:translate-x-0.5 transition-transform" />
                </ResourceLink>
              );
            })}
          </div>
        </GlassCard>

        {/* Single-purpose footer: back to the licensing flow. */}
        <div className="mt-8">
          <GradientButton asChild variant="outline" className="w-full">
            <Link to="/get-licensed">
              <GraduationCap className="h-4 w-4 mr-2" />
              Back to Get Licensed
            </Link>
          </GradientButton>
        </div>
      </motion.div>
    </div>
  );
}
