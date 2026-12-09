import { Link, useLocation } from "react-router-dom";
import { BadgeCheck, BookOpenCheck, CalendarClock, GraduationCap, LayoutList, PhoneCall, UserCheck, Users } from "lucide-react";

import { resolveBrand } from "@/config/brand";
import { useOptionalAuth } from "@/hooks/useAuth";
import { TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { TRAINING_ROUTES, toCanonicalTrainingHref } from "@/lib/trainingRoutes";

const trainingLabel = `${resolveBrand().platformName} Training`;

// Each page's tone (src/lib/tones.ts, 2026-10-28) is the colour its own header bubble wears, so
// the open tab's icon matches the page it opened: the Call list is the brand moment, the
// Pipeline new and scheduled, New hires going well, the Calendar a nudge, training paperwork.
// "Licensed" (2026-11-12, Sam: "I need a tab that shows me licensed agents ... call them and bring them on
// the team") sits right after the Call list, ahead of New hires: licensed people can write business the day
// they join. It is staff-only like the page behind it (admin, VA manager, VA), so it only shows for them.
const WORKSPACE_VIEWS = [
  { label: "Call now", detail: "One tap marks the call", href: "/dashboard/recruiting/call-now", icon: PhoneCall, tone: "hot" },
  { label: "Call list", detail: "Contact, outcome, next step", href: "/dashboard/recruiting", icon: Users, tone: "gold", exact: true },
  { label: "Licensed", detail: "Licensed agents to bring on", href: "/dashboard/recruiting/licensed", icon: BadgeCheck, tone: "good", staffOnly: true },
  { label: "Pipeline", detail: "Everyone, one view", href: "/dashboard/recruiting/pipeline", icon: LayoutList, tone: "cool" },
  // "Licensing" (2026-12-08, Sam: "very easy for me to see a breakdown of agents who pass their
  // insurance license, pass their course"): the Pre-Licensing page existed with no link to it.
  // Its page admits admins and managers only, so the tab shows for the same people.
  { label: "Licensing", detail: "Course, exam, licence", href: "/dashboard/prelicensing", icon: GraduationCap, tone: "royal", licensingAccess: true },
  { label: "New hires", detail: "Hire to first deal", href: "/dashboard/recruits", icon: UserCheck, tone: "good", hireTracking: true },
  { label: "Calendar", detail: "Interviews and calls", href: "/dashboard/calendar", icon: CalendarClock, tone: "warm" },
  { label: trainingLabel, detail: "Ramp to field", href: TRAINING_ROUTES.root, icon: BookOpenCheck, tone: "royal" },
] as const;

/**
 * One URL-addressable recruiting journey; no second product or sidebar island. On a
 * phone the five tabs wrap onto two rows: a sideways-scrolling strip cut "Calendar" to
 * "C" with no sign that anything was there. From sm up they sit on one row.
 *
 * Colour layer (2026-10-28): 15px labels, and the open tab's icon takes its page's tone
 * while the gold underline still says which tab is open. The other tabs stay quiet.
 */
export function RecruitingWorkspaceNav() {
  const { pathname } = useLocation();
  const currentPath = toCanonicalTrainingHref(pathname);
  const auth = useOptionalAuth();
  const isStaff = !!auth && (auth.isAdmin || auth.isVaManager || auth.isVa);
  // Recruiters can work applications, but /dashboard/recruits is restricted to
  // managers and staff. Keep that page's existing access boundary visible here.
  const recruiterOnly = !!auth?.isRecruiter && !isStaff && !auth.isManager;
  const canSeeLicensing = !!auth && (auth.isAdmin || !!auth.isManager);
  const views = WORKSPACE_VIEWS.filter((view) =>
    (!("staffOnly" in view && view.staffOnly) || isStaff)
    && (!("licensingAccess" in view && view.licensingAccess) || canSeeLicensing)
    && (!("hireTracking" in view && view.hireTracking) || !recruiterOnly));

  return (
    <nav aria-label="Recruiting workspace" className="border-b border-border sm:overflow-x-auto">
      <div className="flex flex-wrap gap-1 sm:min-w-max sm:flex-nowrap">
        {views.map((view) => {
          // Interviews and follow-ups are no longer separate destinations: interviews are booked
          // from Calendar and the worklist, follow-ups are the worklist's due and overdue queues.
          const active = ("exact" in view && view.exact
            ? currentPath === view.href
            : currentPath === view.href || currentPath.startsWith(`${view.href}/`))
            || (view.href === "/dashboard/recruiting" && ["/dashboard/recruiting/follow-ups", "/dashboard/recruiting/hires"].includes(currentPath))
            || (view.href === "/dashboard/calendar" && currentPath === "/dashboard/recruiting/interviews");
          const Icon = view.icon;
          return (
            <Link
              key={view.label}
              to={view.href}
              aria-label={view.label}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 border-b-2 px-3 py-2 text-[15px] font-medium leading-5 transition-colors",
                "focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              <Icon className={cn("h-[18px] w-[18px] shrink-0", active && TONE_CLASS[view.tone].text)} aria-hidden="true" />
              <span>{view.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export default RecruitingWorkspaceNav;
