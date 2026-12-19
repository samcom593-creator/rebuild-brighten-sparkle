import type { ElementType } from "react";
import { resolveBrand } from "@/config/brand";
import {
  Activity,
  Instagram,
  BarChart3,
  BookOpen,
  BookOpenCheck,
  Clapperboard,
  Building2,
  ShieldCheck,
  CalendarDays,
  Cloud,
  ContactRound,
  Download,
  FileSearch,
  FolderKanban,
  GraduationCap,
  Bug,
  HelpCircle,
  IdCard,
  Import,
  LayoutGrid,
  ListChecks,
  Megaphone,
  Crown,
  createLucideIcon,
  ScrollText,
  Settings,
  Shield,
  Sparkles,
  Target,
  Trophy,
  UserPlus,
  Users,
  Mic,
  WalletCards,
  Milestone,
  Send,
  PhoneCall,
  Radar,
  Inbox,
  Layers,
} from "lucide-react";

import type { AccountMode } from "@/hooks/useAuth";
import type { Tone } from "@/lib/tones";

// The installed Lucide version has no MessageSquareDollar export.
// Keep the requested symbol using its existing icon factory, without a dependency upgrade.
const MessageSquareDollar = createLucideIcon("MessageSquareDollar", [
  ["path", { d: "M21 15a4 4 0 0 1-4 4H7l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z", key: "bubble" }],
  ["path", { d: "M12 6v12m3-10h-4a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9", key: "dollar" }],
]);


/**
 * MP-332 mode allowlists. `modes` names the account modes that see an entry;
 * omit it for "everyone". Admin always sees everything. Producer modes
 * (agent / manager / agency_owner) get the full selling surface; a Pure
 * Recruiter sees recruiting only; VA staff see the queues they work.
 */
const PRODUCERS: AccountMode[] = ["agent", "manager", "agency_owner"];
const LEADERS: AccountMode[] = ["manager", "agency_owner"];
const RECRUITING: AccountMode[] = ["agent", "manager", "agency_owner", "recruiter", "va", "va_manager"];

/** A per-person permission the database checks, beyond account mode (see useNavGrants). */
export type AgentCloudNavGrant = "sold_calls" | "team_recordings";

export interface AgentCloudNavItem {
  label: string;
  href: string;
  icon?: ElementType;
  adminOnly?: boolean;
  samOnly?: boolean;
  /** A role fallback that duplicates an entry the all-seeing viewer already has elsewhere. */
  hideWhenSeesAll?: boolean;
  /** Account modes that see this item. Omit = everyone. Admin always sees it. */
  modes?: AccountMode[];
  /**
   * Query params that decide this item's active state, compared against the
   * values in `href`. Omit it and the path alone decides, so an item whose href
   * carries a param (Support desk's ?tab=desk) stays active on every tab of its
   * page. Declare it when the item targets one view of a page that other items
   * also point at (Contracting review is My Team's ?view=contracting).
   */
  matchParams?: readonly string[];
  /** Shown only to a viewer holding this grant; an admin sees it regardless. */
  grant?: AgentCloudNavGrant;
  /**
   * builders-2: the route and its data need the manager ROLE (ProtectedRoute allowManagers).
   * account_mode 'manager' alone does not open it, so a manager-mode viewer without the role
   * is not shown a link that lands on the access-denied screen.
   */
  managerRoleRoute?: boolean;
  /**
   * builders-7: also shown to anyone who leads a team (useAuth.isTeamLeader), whatever their
   * account mode. The page scopes its rows to the viewer's own downline.
   */
  teamLeaders?: boolean;
}

export interface AgentCloudNavGroup {
  label: string;
  icon: ElementType;
  items: AgentCloudNavItem[];
  /** Account modes that see this group. Omit = everyone. Admin always sees it. */
  modes?: AccountMode[];
}

export type AgentCloudNavEntry = AgentCloudNavItem | AgentCloudNavGroup;

const BRAND = resolveBrand();
const trainingLabel = `${BRAND.platformName} Training`;

/**
 * The sidebar, rebuilt 2026-08-31 around what an agent actually does.
 *
 * WHAT WAS WRONG WITH THE OLD SHAPE
 *   * "Recruiting" was a junk drawer: recruit pipeline, interviews, follow-ups,
 *     APEX Training, Call Center, recruiting links and Awards. Call Center and
 *     Awards are not recruiting, and training being filed under "recruiting
 *     other agents" is why an agent looking for a script never opened it.
 *   * "Tools" was the second junk drawer: Import, Document review, Resources,
 *     Quoter, Marketing — two owner tools and three agent tools in one bucket.
 *   * TWO different groups both had an item called "Pipeline", one meaning
 *     clients and one meaning recruits.
 *   * Training appeared TWICE after the previous wave added a proper group.
 *   * Owner-only items were scattered across five groups (Finances, Reports,
 *     Contracting Ops, Contract Requests, Import, Document review), so a
 *     manager's sidebar and Sam's differed by items sprinkled everywhere
 *     instead of by one clearly separated section.
 *
 * THE NEW SHAPE is ordered by how often an agent touches it — sell today, run
 * my book, learn, grow the team, then the agency — with everything owner-only
 * collected into one section that simply is not there for anyone else.
 *
 * Ordering rule: if an agent does it daily it is near the top. Training sits
 * third, above recruiting and the agency, because Sam's instruction was that it
 * "should not be hidden away in resources" and it is the thing a new agent needs
 * most in their first month.
 */
/**
 * The sidebar, ordered by ROI. 2026-08-31, Sam: "prioritize ROI, make it
 * simple, no clutter."
 *
 * The rule: an item earns its place by how directly it produces money or a
 * hire. Everything an agent needs to make a dollar today is in the first two
 * groups; everything else is one level down.
 *
 * WHAT WAS CUT rather than reorganised, because "no clutter" means fewer items:
 *   Needs Analysis, Annuity Training, Handbook, Resources, Awards, Hall of
 *   Fame, Challenges and Announcements all moved OUT of the sidebar. Every one
 *   is still routed and reachable — Learn links the training library which
 *   indexes the material, and recognition surfaces hang off the leaderboard —
 *   but none of them is a thing an agent opens to earn. 24 primary links became
 *   16.
 *
 * Ordering is deliberate and not alphabetical:
 *   Sell        money today
 *   Grow        the highest-ROI action in a recruiting agency: hire someone
 *   My Business the book that pays renewals
 *   Learn       the thing that raises the ceiling on all three
 *   Team        recognition and standing
 *   Owner       admin only, absent entirely for everyone else
 *
 * Grow sits SECOND, above the agent's own book, because a hire compounds and a
 * deal does not — this is the sidebar telling an agent where the leverage is.
 */
export const AGENT_CLOUD_PRIMARY_NAV: AgentCloudNavEntry[] = [
  { label: "Home", href: "/dashboard", icon: LayoutGrid },
  { label: "My Tasks", href: "/dashboard/my-tasks", icon: ListChecks },
  { label: "My Day", href: "/dashboard/my-day", icon: ListChecks, adminOnly: true, samOnly: true }, // Sam’s own routine

  {
    label: "Sell",
    icon: Target,
    // Admits VAs for the Call Center: they work the recruit queue all day and
    // would otherwise have no path to it. Every other item stays producer-only.
    modes: [...PRODUCERS, "va", "va_manager"],
    items: [
      { label: "My Pipeline", href: "/dashboard/agent-pipeline", icon: FolderKanban, modes: PRODUCERS },
      { label: "Call Center", href: "/dashboard/call-center", icon: ContactRound },
      // Open to every producer (Sam 12-10: "people can't see dialer"). The page itself admits only users with a dialer seat
      // and tells a switched-off seat so.
      { label: "Galaxy Dialer", href: "/dashboard/dialer", icon: PhoneCall, modes: PRODUCERS },
      // One Calendar entry for producers and the owner; recruiting staff have their role-specific entry below.
      { label: "Calendar", href: "/dashboard/calendar", icon: CalendarDays, modes: PRODUCERS },
    ],
  },

  {
    // Second on purpose. In a recruiting agency a hire compounds; a deal does
    // not. This is the sidebar pointing at the leverage.
    label: "Grow",
    icon: UserPlus,
    modes: RECRUITING,
    items: [
      // Each item names the modes whose route guard admits it (App.tsx). The
      // guards are role based: /dashboard/recruits admits managers, VAs and VA
      // managers; /dashboard/recruiting adds recruiters; /admin/invite-links
      // admits managers only. A plain agent or agency owner gets the referral
      // form, which is open to every signed-in user.
      // Social Command Center (MP-308, 2026-10-28): every platform's messages ranked, the content queue, what
      // pulls applications, and the lane alarm. Sam + Aisha (can_view_sold_calls), like Sold Calls.
      { label: "Social Command", href: "/dashboard/social-command", icon: Radar, grant: "sold_calls" },
      // Plain names (Grow redesign, 2026-10-28): "Recruit Pipeline" and "Recruit Stages" read as
      // the same thing and sat beside "Recruiting Pipeline" and Sell's "My Pipeline". The call
      // list comes first because calling is the daily job. Routes and role gates are unchanged.
      // Call now (2026-12-09): one recruit on screen, one tap marks the call. Same access as the call list.
      { label: "Call now", href: "/dashboard/recruiting/call-now", icon: PhoneCall, modes: ["manager", "recruiter", "va", "va_manager"], managerRoleRoute: true },
      { label: "Call list", href: "/dashboard/recruiting", icon: FolderKanban, modes: ["manager", "recruiter", "va", "va_manager"], managerRoleRoute: true },
      { label: "New hires", href: "/dashboard/recruits", icon: Milestone, modes: ["manager", "va", "va_manager"], managerRoleRoute: true },
      { label: "Invite an agent", href: "/admin/invite-links", icon: UserPlus, modes: ["manager"], managerRoleRoute: true },
      // Instagram command center (MP-305, 2026-10-28): Sam's own DMs. SAM ONLY (2026-11-11): this tab was shown to
      // managers and exposed every DM thread; private surfaces never get a `modes` entry. Guarded by
      // scripts/check-private-surfaces.mjs and the DB audit fn_private_surface_audit().
      { label: "Instagram", href: "/dashboard/inbox/instagram", icon: Instagram, adminOnly: true, samOnly: true },
      { label: "Refer a recruit", href: "/dashboard/referrals/new", icon: Send, modes: ["agent", "agency_owner"] },
      // Interviews are booked from Calendar (open to every signed-in user).
      // Producers and managers reach it under Sell; the staff who book
      // interviews but have no Sell calendar get it here.
      { label: "Calendar", href: "/dashboard/calendar", icon: CalendarDays, modes: ["recruiter", "va", "va_manager"], hideWhenSeesAll: true },
      // Interviews and Follow-ups are not standalone destinations: interviews are
      // booked from Calendar and follow-ups are the worklist's due queues.
      // Staff accounts (the former top-level "VA Team") live here too.
      { label: "Staff accounts", href: "/va-team", icon: Users, modes: ["va_manager"] },
      // Contracting is tracked by hand on My Team's Contracting view (read-only for VAs). The old Ethos / cases pages are history.
      { label: "Contracting review", href: "/dashboard/team?view=contracting", icon: ScrollText, modes: ["va", "va_manager"], hideWhenSeesAll: true, matchParams: ["view"] },
    ],
  },

  {
    label: "My Business",
    icon: BookOpen,
    modes: PRODUCERS,
    items: [
      { label: "Book of Business", href: "/dashboard/production", icon: BookOpen },
      // The day's start (2026-10-16): the easiest resells from every book and call, ranked. Admins and Aisha, like Sold Calls.
      { label: "Easy Resells", href: "/dashboard/easy-resells", icon: Sparkles, grant: "sold_calls" },
      // Book Flips is now a tab inside Book Reconciliation (/dashboard/book-quality); the
      // /dashboard/books route stays for EasyResells deep links. No standalone sidebar item.
      // Admins plus call_access_grants rows (can_view_sold_calls — managed on Sold Calls); grantees
      // work in manager mode, so a mode list could not reach them.
      { label: "Sold Calls", href: "/dashboard/sold-calls", icon: PhoneCall, grant: "sold_calls" },
      // Graded dialer calls for training (MP-310, 2026-10-28): the great calls and the objections turned. Same access as Sold Calls.
      { label: "Call Training", href: "/dashboard/call-training", icon: GraduationCap, grant: "sold_calls" },
      // Leads (MP-LEAD-MANAGER, 2026-11-03): ONE console over every pool — marketing (client_leads),
      // dialer, the re-write pile and lapsed win-back. Filter, type a live agent, drop the pack into their
      // portal; resale ledger stops a lead going out twice. Supersedes the old dialer-only Lead Bundles page,
      // whose /dashboard/lead-bundles URL now redirects here.
      { label: "Lead Manager", href: "/dashboard/lead-manager", icon: Layers, grant: "sold_calls" },
      { label: "Lead training", href: "/dashboard/lead-training", icon: Layers, grant: "sold_calls" },
      // The leads given to you to work (MP-310 wave 3). Every producer.
      { label: "My Leads", href: "/dashboard/my-leads", icon: Inbox },
      { label: "Finances", href: "/dashboard/finances", icon: WalletCards },
      // "Policy retention" was removed on the owner's word (2026-12-08); its old address opens Finances.
    ],
  },

  {
    label: "Learn",
    icon: GraduationCap,
    modes: PRODUCERS,
    items: [
      { label: "Training", href: "/dashboard/training/library", icon: BookOpenCheck },
      { label: "Resources", href: "/dashboard/resources", icon: Clapperboard },
      // Every dialer call is recorded and transcribed (Sam, 2026-12-09). The database scopes the rows:
      // own calls; a leader's downline; the owner sees all.
      { label: "My recordings", href: "/dashboard/recordings", icon: Mic, matchParams: ["view"] },
      { label: "Team recordings", href: "/dashboard/recordings?view=team", icon: Users, grant: "team_recordings", matchParams: ["view"] },
    ],
  },

  {
    label: "Team",
    icon: Users,
    modes: [...PRODUCERS, "recruiter"],
    items: [
      { label: "Leaderboard", href: "/dashboard/leaderboard", icon: Trophy, modes: PRODUCERS },
      { label: "Wins & Awards", href: "/dashboard/awards", icon: Crown },
      { label: "My Team", href: "/dashboard/team", icon: Users },
      // MP-TEAM-RECOVERY (2026-11-27): the call sheet and the recovery queue are one page with a shared
      // state filter. Leaders call the people under them; the database scopes the rows (MP-ETHOS-CALLSHEET).
      { label: "Team recovery", href: "/dashboard/team-recovery", icon: PhoneCall, modes: LEADERS, teamLeaders: true },
      // MP-304: a leader's whole process on one page — recruit link, Join link (hire + contract in one), the board.
      { label: "Contracts", href: "/dashboard/contracts", icon: FileSearch, modes: LEADERS, teamLeaders: true },
      { label: "Grow my team", href: "/dashboard/grow", icon: UserPlus, modes: LEADERS, teamLeaders: true },
    ],
  },

  {
    // Owner-only, in one place. A manager's sidebar differs from Sam's by this
    // section being absent, not by items sprinkled through five groups.
    label: "Owner",
    icon: Building2,
    items: [
      { label: "Money Inbox", href: "/dashboard/money-inbox", icon: MessageSquareDollar, adminOnly: true, samOnly: true },
      { label: "Launch Board", href: "/dashboard/launch-board", icon: Megaphone, adminOnly: true, samOnly: true }, // camera library: Sam only
      { label: "Accounts", href: "/dashboard/accounts", icon: IdCard, adminOnly: true },
      { label: "Brand Command", href: "/dashboard/admin/brand-command", icon: Crown, adminOnly: true },
      // Two-carrier daily pull (MP-CARRIER-DAILY): Ethos + Chubb book, chargebacks, and the
      // policies in a carrier portal the site has not recorded. Owner-only (carrier_command() is is_owner()).
      { label: "Carrier Command", href: "/dashboard/carrier-command", icon: ShieldCheck, adminOnly: true, samOnly: true },
      // Agency-wide financial analytics remain admin-only; personal finances live under My Business.
      { label: "Reports", href: "/dashboard/analytics", icon: BarChart3, adminOnly: true },
      // One front door. The review is the working view; the older pages (requests, operations, Ethos, Aflac sends,
      // documents, audit) are reachable from its "Earlier records" row, as history and reference.
      { label: "Master onboarding", href: "/dashboard/onboarding-master", icon: ListChecks, adminOnly: true },
      { label: "Contracting", href: "/dashboard/contracting", icon: FileSearch, adminOnly: true },
      { label: "Import", href: "/dashboard/import", icon: Import, adminOnly: true },
      // MP-WIB-ADMIN-NAV-ORPHANS: two requireAdmin owner surfaces were live routes with
      // ZERO path in the desktop sidebar or Cmd+K — reachable only by typing the URL.
      // Agent Duplicates is the identity-merge surface apex-doctor Check #14 mails Sam
      // weekly; Strikes is the agent-conduct surface Sam named a primary admin goal. Both
      // are pinned navigable by check:admin-route-navigable so this can't silently regress.
      { label: "Agent Duplicates", href: "/admin/agent-duplicates", icon: IdCard, adminOnly: true },
      { label: "Strikes", href: "/dashboard/strikes", icon: Shield, adminOnly: true },
      // MP-302: subscriptions, integrations and what is owed, in one place.
      { label: "ReadyMode calls", href: "/dashboard/readymode", icon: PhoneCall, adminOnly: true },
      { label: "Dialer Commands", href: "/dashboard/dialer-commands", icon: PhoneCall, adminOnly: true, samOnly: true },
      { label: "System", href: "/dashboard/system-health", icon: Activity, adminOnly: true, samOnly: true },
    ],
  },
];

/**
 * Applicant nav (2026-09-07). A login with role agent and NO agents row is an
 * applicant, not a producer: applying mints the login and the confirmation
 * page signs them in. They were getting Sell / Grow / My Business and a
 * dead-end "finishing your profile" page — 399 such logins, 2 that day.
 * Four links, each a real next step; the home page carries the rest.
 */
export const APPLICANT_NAV: AgentCloudNavEntry[] = [
  { label: "Home", href: "/dashboard", icon: LayoutGrid },
  { label: "Get licensed", href: "/get-licensed", icon: GraduationCap },
  { label: "Training", href: "/dashboard/training/library", icon: BookOpenCheck },
  { label: "Support desk", href: "/dashboard/help?tab=desk", icon: HelpCircle },
];

export const AGENT_CLOUD_ACCOUNT_NAV: AgentCloudNavEntry[] = [
  {
    label: "Settings",
    icon: Settings,
    items: [
      { label: "Account settings", href: "/dashboard/settings", icon: Settings },
      { label: "Support desk", href: "/dashboard/help?tab=desk", icon: HelpCircle },
      { label: "Report a bug", href: "/dashboard/help?tab=desk&topic=bug", icon: Bug, matchParams: ["topic"] },
      { label: `Install ${BRAND.shortName} app`, href: "/install", icon: Download },
    ],
  },
  { label: "Producer Profile", href: "/dashboard/profile", icon: IdCard, modes: PRODUCERS },
];

/**
 * One tone per top-level section (colour layer, 2026-10-28), defined here and nowhere else. The
 * rail's bubbles, the active item's tint, a favourite's star and the phone tabs all read this
 * map, so Grow is the same purple on the desktop rail, in the phone's Recruiting tab and on a
 * pinned Call list. The meanings follow src/lib/tones.ts:
 *
 *   Home, My Day                 gold   the person's own day, the brand moment
 *   Sell, My Business            good   money going well
 *   Grow, Get licensed           royal  hiring and licensing are paperwork and promise
 *   Learn, Training              warm   a nudge to get better
 *   Team                         cool   people
 *   Owner, Settings, Producer
 *   Profile, Support desk        slate  quiet tooling; never hot, because hot means act now
 *
 * A label outside the map (the phone's Admin and Numbers tabs) is slate.
 */
export const NAV_SECTION_TONE: Readonly<Record<string, Tone>> = {
  Home: "gold",
  "My Day": "gold",
  "My Tasks": "gold",
  Sell: "good",
  "My Business": "good",
  Grow: "royal",
  "Get licensed": "royal",
  Learn: "warm",
  Training: "warm",
  Team: "cool",
  Owner: "slate",
  Settings: "slate",
  "Producer Profile": "slate",
  "Support desk": "slate",
};

/** The tone of a top-level section by label; slate for a label the map does not name. */
export function navSectionTone(label: string | null | undefined): Tone {
  return (label && NAV_SECTION_TONE[label]) || "slate";
}

export function isAgentCloudGroup(entry: AgentCloudNavEntry): entry is AgentCloudNavGroup {
  return "items" in entry;
}

export function agentCloudPathIsActive(pathname: string, href: string): boolean {
  const target = href.split("?")[0];
  if (target === "/dashboard") return pathname === target;
  if (target === "/dashboard/recruiting") return pathname === target;
  if (target === "/dashboard/contracting") return pathname === target
    || ["requests", "carriers", "documents", "history"].some(section => pathname === `${target}/${section}`);
  return pathname === target || pathname.startsWith(`${target}/`);
}

/** The pair react-router's useLocation() returns; `search` keeps its leading "?". */
export interface AgentCloudLocation {
  pathname: string;
  search: string;
}

/**
 * The query half of the active rule. True when every param the item declares
 * in `matchParams` holds the same value in the location as in the item's href.
 * No declaration means the path alone decides.
 */
export function agentCloudSearchMatches(search: string, href: string, matchParams?: readonly string[]): boolean {
  if (!matchParams || matchParams.length === 0) return true;
  const wanted = new URLSearchParams(href.split("?")[1] ?? "");
  const actual = new URLSearchParams(search);
  return matchParams.every((key) => actual.get(key) === wanted.get(key));
}

/**
 * Path and params resolved separately: the path through agentCloudPathIsActive,
 * the params through the item's own declaration. The desktop rail and the
 * phone nav both read this, so a tab that targets one view of a page lights on
 * that view and on no other.
 */
export function agentCloudItemIsActive(location: AgentCloudLocation, item: Pick<AgentCloudNavItem, "href" | "matchParams">): boolean {
  return agentCloudPathIsActive(location.pathname, item.href) && agentCloudSearchMatches(location.search, item.href, item.matchParams);
}

/**
 * A group is active when the route sits inside one of its items. Grow also
 * owns the nested recruiting routes (/dashboard/recruiting/...) the manifest
 * lists under no item.
 */
export function agentCloudGroupIsActive(location: AgentCloudLocation, group: AgentCloudNavGroup): boolean {
  return group.items.some((item) => agentCloudItemIsActive(location, item))
    || (group.label === "Grow" && location.pathname.startsWith("/dashboard/recruiting/"));
}

/** The auth signals the applicant rule reads. All come from useAuth and useRolePreview. */
export interface ApplicantSignals {
  authLoading: boolean;
  isAdmin: boolean;
  isManager: boolean;
  isAgent: boolean;
  hasAgentRecord: boolean;
  isPreviewing: boolean;
}

/**
 * One applicant rule for every surface (sidebar, phone nav). An applicant is a
 * role-agent login with no agents row: applying mints the login and the
 * confirmation page signs them in. Gated on auth having finished loading so a
 * real producer never flashes the applicant rail while their agents row is
 * still in flight, and off while Sam previews a role.
 */
export function isApplicantViewer(signals: ApplicantSignals): boolean {
  return !signals.authLoading
    && !signals.isAdmin
    && !signals.isManager
    && signals.isAgent
    && !signals.hasAgentRecord
    && !signals.isPreviewing;
}

/**
 * Sidebar group expansion. Every group starts open. A chevron click is an
 * explicit choice that stands, for the active group too, until the route moves
 * into a group the user is not already in; entering a group opens it and
 * touches nothing else. Pure so the rule is testable without React.
 */
export interface NavGroupExpansion {
  /** Labels of the groups the route sat in when last reconciled. */
  activeGroups: readonly string[];
  /** Explicit choices: true open, false closed. Unchosen groups open only on their current route. */
  choices: Readonly<Record<string, boolean>>;
}

export function initialGroupExpansion(activeGroups: readonly string[]): NavGroupExpansion {
  return { activeGroups, choices: {} };
}

/** Returns the same object when the active set is unchanged, so a render can compare by identity. */
export function reconcileGroupExpansion(state: NavGroupExpansion, activeGroups: readonly string[]): NavGroupExpansion {
  const unchanged = state.activeGroups.length === activeGroups.length
    && activeGroups.every((label) => state.activeGroups.includes(label));
  if (unchanged) return state;
  const choices: Record<string, boolean> = { ...state.choices };
  for (const label of activeGroups) {
    if (!state.activeGroups.includes(label)) delete choices[label];
  }
  return { activeGroups, choices };
}

export function isNavGroupOpen(state: NavGroupExpansion, label: string): boolean {
  return state.choices[label] ?? state.activeGroups.includes(label);
}

export function toggleNavGroup(state: NavGroupExpansion, label: string): NavGroupExpansion {
  return { ...state, choices: { ...state.choices, [label]: !isNavGroupOpen(state, label) } };
}

/**
 * Breadcrumbs for routes the nav does not list, or lists under a different
 * path. Checked before the nav walk so a page reads the same name the sidebar
 * gives it (the favorites star saves this label too).
 */
const ROUTE_CRUMBS: Record<string, string[]> = {
  "/dashboard/inbox/instagram": ["Grow", "Instagram"],
  "/dashboard/settings": ["Settings", "Account"],
  "/dashboard/settings/agency": ["Settings", "Agency"],
  "/dashboard/settings/notifications": ["Settings", "Notifications"],
  "/dashboard/settings/security": ["Settings", "Security"],
  "/dashboard/settings/billing": ["Settings", "Billing"],
  "/dashboard/settings/nova-pro": ["Settings", "Assistant"],
  "/dashboard/training/sales-course": ["Learn", "Field Course"],
  "/dashboard/call-lab": ["Learn", "Call Lab"],
  "/dashboard/my-commissions": ["My Business", "Finances"],
  "/dashboard/my-plaques": ["Team", "Wins & Awards", "History"],
  // Grow's "Contracting review" (a support-team link to ?view=contracting) shares this path and is listed first, so the
  // path-only walk named My Team "Grow / Contracting review" for everyone (OVERHAUL-myteam, 2026-10-31).
  "/dashboard/team": ["Team", "My Team"],
  "/dashboard/grow": ["Team", "Grow my team"],
  "/dashboard/contracting/downlines": ["Team", "Grow my team"],
  "/dashboard/contracting/requests": ["Contracting", "Requests"],
  "/dashboard/contracting/history": ["Contracting", "Intake history"],
  "/dashboard/contracting/carriers": ["Contracting", "Carriers"],
  "/dashboard/contracting/documents": ["Contracting", "Writing numbers"],
  "/dashboard/recruiting/call-now": ["Grow", "Call now"],
  "/dashboard/recruiting/pipeline": ["Grow", "Pipeline"],
  "/dashboard/recruiting/hires": ["Grow", "Call list"],
  "/dashboard/book-of-business": ["My Business", "Retention"],
  "/dashboard/books": ["My Business", "Book Flips"],
  "/dashboard/my-deals": ["My Business", "Book of Business"],
  "/dashboard/nova": ["Support desk"],
  "/dashboard/help": ["Support desk"],
};

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f-]{8,}|[0-9a-f]{16,}|\d+)$/i;

export function agentCloudBreadcrumb(pathname: string, search = ""): string[] {
  const params = new URLSearchParams(search);
  if (pathname === "/dashboard/team" && params.get("view") === "contracting") {
    return ["Team", "Contracting review"];
  }
  if (pathname === "/dashboard/recordings" && params.get("view") === "team") {
    return ["Learn", "Team recordings"];
  }
  if (pathname === "/dashboard/help" && params.get("tab") === "desk") {
    return ["Support", "Support desk"];
  }
  const override = ROUTE_CRUMBS[pathname];
  if (override) return override;
  for (const entry of [...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV]) {
    if (isAgentCloudGroup(entry)) {
      const child = entry.items.find((item) => agentCloudPathIsActive(pathname, item.href));
      if (child) return [entry.label, child.label];
    } else if (agentCloudPathIsActive(pathname, entry.href)) {
      return [entry.label];
    }
  }
  // Detail routes (/dashboard/agents/:id and friends) end in a record id.
  // Name the section instead of title-casing a UUID.
  const segments = pathname.split("/").filter(Boolean);
  let final = segments.at(-1) ?? "Home";
  if (ID_SEGMENT.test(final)) final = segments.at(-2) ?? "Home";
  return [final.replace(/-/g, " ").replace(/\b\w/g, (character) => character.toUpperCase())];
}

/** Splits an href ("/dashboard/team?view=contracting") into the pair the active rule reads. */
export function navHrefLocation(href: string): AgentCloudLocation {
  const [pathname, query = ""] = href.split("?");
  return { pathname, search: query ? `?${query}` : "" };
}

/**
 * The top-level section a location sits in, by the same rule that lights the rail (path and
 * declared params, Grow's nested recruiting routes included), walking the entries the viewer
 * actually sees so a VA's Calendar resolves to Grow while a producer's resolves to Sell. The
 * breadcrumb overrides answer for routes the manifest lists under no item. Null when no
 * section owns the location.
 */
export function navSectionForLocation(location: AgentCloudLocation, entries: readonly AgentCloudNavEntry[]): string | null {
  for (const entry of entries) {
    if (isAgentCloudGroup(entry)) {
      if (agentCloudGroupIsActive(location, entry)) return entry.label;
    } else if (agentCloudItemIsActive(location, entry)) {
      return entry.label;
    }
  }
  const crumb = ROUTE_CRUMBS[location.pathname]?.[0];
  return crumb && NAV_SECTION_TONE[crumb] !== undefined ? crumb : null;
}

/** The tone of the section that owns a location; slate when none does. */
export function navSectionToneForLocation(location: AgentCloudLocation, entries: readonly AgentCloudNavEntry[]): Tone {
  return navSectionTone(navSectionForLocation(location, entries));
}

export interface AgentCloudNavViewer {
  isSam?: boolean;
  /** Actual manager role (or the manager role being previewed); account mode alone does not grant route access. */
  isManager?: boolean;
  /** Admin outside role preview: sees every entry. */
  seesAll: boolean;
  /** Leads a team (useAuth.isTeamLeader, false while previewing): opens `teamLeaders` items in any mode. */
  leadsTeam?: boolean;
  /** Account mode the entries are filtered for (the previewed mode while previewing). */
  viewMode: AccountMode;
  /** Per-person grants (useNavGrants). Omit = none. */
  grants?: ReadonlySet<AgentCloudNavGrant>;
}

/**
 * The sidebar's visibility rule: an entry shows when it is not adminOnly (or
 * the viewer sees all) and it has no `modes` list or the viewer's mode is in
 * it. Groups left with no items are dropped. Mirrors GlobalSidebar.tsx.
 */
export function filterAgentCloudNav(entries: AgentCloudNavEntry[], viewer: AgentCloudNavViewer): AgentCloudNavEntry[] {
  const modeAllows = (modes?: AccountMode[]) => viewer.seesAll || !modes || modes.includes(viewer.viewMode);
  // A role fallback (the VA's Calendar, the VA's Contracting review) duplicates an entry the all-seeing viewer already
  // has elsewhere; it is for the roles that lack the original, not a second copy for the owner.
  const notDuplicateForOwner = (item: { hideWhenSeesAll?: boolean }) => !(viewer.seesAll && item.hideWhenSeesAll);
  // Every sold_calls destination currently has requireAdmin + allowManagers in App.tsx.
  // A data grant alone cannot admit a plain producer through that route gate.
  const grantAllows = (item: { grant?: AgentCloudNavGrant }) => {
    if (item.grant === "team_recordings") return (viewer.isSam && viewer.seesAll) || viewer.grants?.has(item.grant) === true;
    return !item.grant || viewer.seesAll || (viewer.isManager === true && Boolean(viewer.grants?.has(item.grant)));
  };
  const itemModeAllows = (item: AgentCloudNavItem) => modeAllows(item.modes) || (item.teamLeaders === true && viewer.leadsTeam === true);
  // A manager-mode viewer without the manager role cannot open a route gated on that role.
  const roleRouteAllows = (item: AgentCloudNavItem) =>
    !item.managerRoleRoute || viewer.seesAll || viewer.viewMode !== "manager" || viewer.isManager === true;
  return entries
    .filter((entry) => !(!isAgentCloudGroup(entry) && entry.adminOnly && !viewer.seesAll))
    .filter((entry) => isAgentCloudGroup(entry) || (!entry.samOnly || viewer.isSam))
    .filter((entry) => isAgentCloudGroup(entry) || grantAllows(entry))
    .filter((entry) => modeAllows(entry.modes))
    .map((entry) => (isAgentCloudGroup(entry)
      ? { ...entry, items: entry.items.filter((item) => (!item.adminOnly || viewer.seesAll) && (!item.samOnly || viewer.isSam) && itemModeAllows(item) && roleRouteAllows(item) && notDuplicateForOwner(item) && grantAllows(item)) }
      : entry))
    .filter((entry) => !isAgentCloudGroup(entry) || entry.items.length > 0);
}

export interface AgentCloudNavLink {
  label: string;
  href: string;
  icon?: ElementType;
  group?: string;
}

/** Flatten nav entries into links, first occurrence of each href wins. */
export function flattenAgentCloudNav(entries: AgentCloudNavEntry[]): AgentCloudNavLink[] {
  const seen = new Set<string>();
  const links: AgentCloudNavLink[] = [];
  const add = (link: AgentCloudNavLink) => {
    if (seen.has(link.href)) return;
    seen.add(link.href);
    links.push(link);
  };
  for (const entry of entries) {
    if (isAgentCloudGroup(entry)) {
      for (const item of entry.items) add({ label: item.label, href: item.href, icon: item.icon, group: entry.label });
    } else {
      add({ label: entry.label, href: entry.href, icon: entry.icon });
    }
  }
  return links;
}
