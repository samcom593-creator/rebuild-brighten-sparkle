export interface ProductionHire {
  agent_id: string;
  name: string;
  manager_name: string | null;
  licensed: boolean | null;
  has_license_state: boolean;
  inactive_reason: string | null;
  follow_up_on: string | null;
  follow_up_note: string | null;
  hire_age: number;
  hire_day: string;
  in_range: boolean;
  field_due: string;
  deal_due: string;
  field_day: string | null;
  first_deal: string | null;
  paid_day: string | null;
  recorded_paid_day: string | null;
  statement_ref: string | null;
  hit_days: number;
  calls_7d: number;
  contracting_state: string | null;
  lead_grant_at: string | null;
  training_complete: boolean | null;
}

export interface ProductionFollowUp {
  agent_id: string;
  name: string;
  manager_name: string | null;
  last_deal: string;
  deals_today: number;
  hit_days: number;
  deal_days_recent: number;
  follow_up_on: string | null;
  follow_up_note: string | null;
}

export interface OwnerProductionWorklist {
  today: string;
  deals_goal: number;
  licensed_hires_today: number;
  producers_at_goal_today: number;
  producers_at_goal?: Array<Pick<ProductionFollowUp, "agent_id" | "name" | "deals_today">>;
  production_degraded: boolean;
  stale_production_sources?: { origin: string; last_posted: string | null }[];
  has_verified_payouts: boolean;
  hires: ProductionHire[];
  producers: ProductionFollowUp[];
}

export type HireLens = "all" | "field" | "deal" | "paid" | "regular" | "carryover";

export function matchesHireLens(hire: ProductionHire, lens: HireLens): boolean {
  if (lens === "carryover") return !hire.in_range;
  if (!hire.in_range) return false;
  switch (lens) {
    case "all": return true;
    case "field": return !!hire.field_day && hire.field_day <= hire.field_due;
    case "deal": return !!hire.first_deal;
    case "paid": return !!hire.paid_day;
    case "regular": return hire.hit_days >= 3;
  }
}

export function getHireIntervention(hire: ProductionHire, today: string, degraded: boolean) {
  const person = `/dashboard/team?person=${encodeURIComponent(hire.agent_id)}`;
  const fieldDue = !hire.field_day && today >= hire.field_due;
  const dealLate = !hire.first_deal && today > hire.deal_due;
  const followUpDue = !!hire.follow_up_on && hire.follow_up_on <= today;
  const urgent = !hire.inactive_reason && (fieldDue || dealLate || !hire.manager_name || followUpDue);
  const checkpoint = !hire.field_day ? hire.field_due : !hire.first_deal ? hire.deal_due : null;
  const result = (action: string, detail: string, href: string | null = person) => ({ action, detail, href, urgent, checkpoint });

  if (hire.inactive_reason) return result("View record", hire.inactive_reason, hire.inactive_reason === "Exited" ? null : person);
  if (!hire.manager_name) return result("Assign manager", "Owner action required");
  if (!hire.first_deal) {
    if (!hire.licensed) return result("Clear licensing", "License pending");
    if (!hire.has_license_state) return result("Confirm license state", "State eligibility needs review");
    if (!hire.field_day && (!hire.contracting_state || hire.contracting_state === "no_record" || hire.contracting_state === "partial")) {
      return result("Review contracting", "Check carrier clearance");
    }
    if (!hire.field_day && !hire.lead_grant_at) return result("Check lead access", "Starter lead grant needs verification");
    if (!hire.field_day && hire.training_complete === false) {
      return result("Review training and field entry", "Required training incomplete",
        `/dashboard/training/progress?agentId=${encodeURIComponent(hire.agent_id)}`);
    }
    if (!hire.field_day) return result("Run coached field block", "Field activity unverified");
    if (degraded) return result("Review first deal", "Confirm whether a first deal was posted");
    if (hire.calls_7d === 0) return result("Restart coached dialing", "No recent call activity verified");
    return result("Coach the close", "Field activity verified");
  }
  if (!hire.paid_day) return result("Verify first commission", hire.hit_days >= 3 ? "Repeat production verified" : "Follow commission and next deal");
  if (hire.hit_days < 3) return result("Coach the next deal", "First commission verified");
  return result("View producer", "First commission and recent pace verified");
}

export function productionPriorities(data: OwnerProductionWorklist) {
  const inactive = new Set(data.hires.filter(h => h.inactive_reason).map(h => h.agent_id));
  const people = new Map([...data.producers, ...data.hires].map(p => [p.agent_id, p]));
  return Array.from(people.values()).flatMap(person => {
    if (inactive.has(person.agent_id)) return [];
    const hire = "field_due" in person ? getHireIntervention(person, data.today, data.production_degraded) : null;
    const due = person.follow_up_on;
    const lane: "Needs ownership" | "Act today" | "Scheduled" | null = !person.manager_name ? "Needs ownership"
      : (due && due <= data.today) || hire?.urgent ? "Act today"
      : due ? "Scheduled" : null;
    if (!lane) return [];
    return [{
      person, lane, due, checkpoint: hire?.checkpoint,
      action: !person.manager_name ? "Assign manager" : hire?.action ?? "Review follow-up",
      detail: hire?.detail ?? "Check the last commitment and record the next step.",
      href: hire?.href ?? "/dashboard/team?person=" + encodeURIComponent(person.agent_id),
    }];
  }).sort((a, b) => (a.due ?? a.checkpoint ?? "").localeCompare(b.due ?? b.checkpoint ?? "") || a.person.name.localeCompare(b.person.name));
}
