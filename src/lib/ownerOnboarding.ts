export type OnboardingStage = "Licensing" | "Licensed" | "Intake" | "At MGN" | "Sent to Ethos" |
  "Contract sent" | "Contracted" | "Producing" | "Dormant" | "Exited";

export interface OnboardingAgent {
  id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  owner_comp: number | null;
  leg_id: string | null;
  leg_name: string | null;
  manager_name: string | null;
  ethos_agency: string | null;
  comp: number | null;
  active: boolean;
  can_follow_up: boolean;
  leader: boolean;
  license: string;
  license_step: string | null;
  has_states: boolean;
  stage: OnboardingStage;
  contracted: boolean;
  on_ethos: boolean;
  carrier_complete: boolean;
  hierarchy_conflict: boolean;
  hierarchy_gap: boolean;
  mgn_match: boolean;
  mgn_conflict: boolean;
  mgn_sent: boolean;
  mgn_unknown: boolean;
  mgn_comp: string | null;
  mgn_comp_differs: boolean;
  mgn_upline_differs: boolean;
  mgn_updates: number;
  mgn_rows: number;
  intake_at: string | null;
  intake_status: string | null;
  review_reason: string | null;
  delivery_state: string | null;
  delivery_at: string | null;
  contracted_at: string | null;
  contract_sent_at: string | null;
  carriers: Array<{name: string; status: string; sent_at: string | null; completed_at: string | null}>;
  hire_day: string | null;
  field_due: string | null;
  field_day: string | null;
  deal_due: string | null;
  hire_first_deal: string | null;
  first_posted: string | null;
  last_posted: string | null;
  paid_day: string | null;
  days_to_first: number | null;
  deals_30d: number;
  ap_30d: number;
  training_complete: boolean | null;
  lead_grant_at: string | null;
  slack_joined_at: string | null;
  onboarding_completed_at: string | null;
  communications: Array<{channel: string; kind: string; status: string; at: string; note: string | null}>;
  last_touch_at: string | null;
  follow_up_on: string | null;
  follow_up_note: string | null;
  record_day: string;
}

export interface OnboardingDashboard {
  today: string;
  mgn_fetched_at: string | null;
  ethos_snapshot_on: string | null;
  production_degraded: boolean;
  agents: OnboardingAgent[];
  unmatched: Array<{source: "Ethos" | "MGN" | "MGN update"; name: string; row_no: number | null; comp: string | null; state: string | null}>;
}

export const onboardingStages: OnboardingStage[] = [
  "Licensing", "Licensed", "Intake", "At MGN", "Sent to Ethos", "Contract sent",
  "Contracted", "Producing", "Dormant", "Exited",
];

export function phoenixDay(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", dateStyle: "short" }).format(new Date(value));
}

export function ageDays(today: string, day: string | null) {
  const start = phoenixDay(day);
  return start ? Math.max(0, Math.round((Date.parse(today) - Date.parse(start)) / 86_400_000)) : null;
}

export function needsReconciliation(agent: OnboardingAgent) {
  return agent.mgn_conflict || agent.mgn_unknown || agent.hierarchy_conflict ||
    agent.hierarchy_gap || agent.mgn_comp_differs || agent.mgn_upline_differs || (agent.mgn_updates > 0 && !agent.mgn_match);
}

export function needsRecovery(agent: OnboardingAgent, today: string) {
  if (!agent.contracted || agent.license !== "licensed" || agent.deals_30d > 0) return false;
  if (!agent.active || agent.stage === "Dormant") return true;
  return (ageDays(today, agent.contracted_at ?? agent.hire_day ?? agent.record_day) ?? 0) >= 14;
}

export function nextOnboardingAction(agent: OnboardingAgent, today: string) {
  if (agent.follow_up_on && agent.follow_up_on <= today) {
    return { text: agent.follow_up_note || "Complete scheduled follow-up", priority: 0 };
  }
  if (needsReconciliation(agent)) return { text: "Verify identity, upline or MGN row", priority: 1 };
  if (needsRecovery(agent, today)) return { text: "Confirm standing and set a return-to-field date", priority: 3 };
  if (!agent.active) return { text: "Review standing before reactivation", priority: 8 };
  if (agent.stage === "Producing") return { text: "Review repeat production and recruiting readiness", priority: 9 };
  if (agent.stage === "Dormant") return { text: "Confirm licensing and carrier standing", priority: 6 };
  if (agent.intake_status === "needs_review" || ["manual_review", "not_configured", "failed"].includes(agent.delivery_state ?? "")) {
    return { text: "Clear the contracting hold", priority: 1 };
  }
  if (agent.license === "licensed" && !agent.has_states) return { text: "Confirm licensed states", priority: 2 };
  if (!agent.contracted) {
    switch (agent.stage) {
      case "Contract sent": return { text: "Confirm agent received the carrier invite", priority: 2 };
      case "Sent to Ethos": return { text: "Verify carrier approval or portal access", priority: 2 };
      case "At MGN": return { text: "Confirm MGN has sent the request to Ethos", priority: 2 };
      case "Intake": return { text: "Check intake and MGN handoff", priority: 2 };
      case "Licensed": return { text: "Confirm onboarding contact and send the MGN link", priority: 2 };
      default: return { text: "Set and verify the next licensing milestone", priority: 5 };
    }
  }
  if (!agent.field_day && !agent.first_posted) return { text: "Seat on My Leads and book the first field block", priority: 2 };
  if (!agent.first_posted) return { text: "Review activity and coach the first posted deal", priority: 2 };
  return { text: "Review repeat production", priority: 7 };
}

export function dueForOnboarding(agent: OnboardingAgent, today: string) {
  if (agent.follow_up_on) return agent.follow_up_on <= today;
  if (needsReconciliation(agent)) return true;
  if (!agent.active || needsRecovery(agent, today) || agent.first_posted) return false;
  if (agent.intake_status === "needs_review" || ["manual_review", "not_configured", "failed"].includes(agent.delivery_state ?? "")) return true;
  const age = ageDays(today, agent.hire_day ?? agent.record_day) ?? 0;
  if (!agent.contracted) {
    if (!agent.last_touch_at && age >= 1) return true;
    if (agent.license === "licensed" && !agent.intake_at && !agent.mgn_match && !agent.contract_sent_at) return age >= 1;
    return (ageDays(today, agent.contract_sent_at ?? agent.delivery_at ?? agent.intake_at ?? agent.last_touch_at) ?? age) >= 2;
  }
  return !agent.field_day
    ? (agent.field_due ? today >= agent.field_due : age >= 2)
    : (agent.deal_due ? today >= agent.deal_due : age >= 3);
}

export function summarizeOnboarding(agents: OnboardingAgent[], today: string) {
  const cohort = agents.filter((agent) => agent.hire_day && (ageDays(today, agent.hire_day) ?? 90) < 90);
  const firstDealDays = cohort.flatMap((agent) => agent.days_to_first === null ? [] : [agent.days_to_first]).sort((a, b) => a - b);
  const middle = Math.floor(firstDealDays.length / 2);
  const median = firstDealDays.length === 0 ? null : firstDealDays.length % 2
    ? firstDealDays[middle] : (firstDealDays[middle - 1] + firstDealDays[middle]) / 2;
  return {
    hires: cohort.length,
    contracted: cohort.filter((agent) => agent.contracted).length,
    fieldOnTime: cohort.filter((agent) => agent.field_day && agent.field_due && agent.field_day <= agent.field_due).length,
    firstDeals: firstDealDays.length,
    median,
    due: agents.filter((agent) => dueForOnboarding(agent, today)).length,
    recovery: agents.filter((agent) => needsRecovery(agent, today)).length,
  };
}

export function groupOnboardingOwners(agents: OnboardingAgent[]) {
  const groups = new Map<string, OnboardingAgent[]>();
  for (const agent of agents) {
    const group = groups.get(agent.owner_id) ?? [];
    group.push(agent);
    groups.set(agent.owner_id, group);
  }
  return [...groups].map(([id, rows]) => {
    const legs = new Set(rows.flatMap((row) => row.active && row.leg_id ? [row.leg_id] : []));
    return { id, name: rows[0].owner_name, comp: rows[0].owner_comp, rows, legs: legs.size };
  }).sort((a, b) => b.legs - a.legs || b.rows.length - a.rows.length || a.name.localeCompare(b.name));
}
