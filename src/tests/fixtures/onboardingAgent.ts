import type { OnboardingAgent } from "@/lib/ownerOnboarding";

/** A synthetic active, licensed, contracted agent who has never sold. Patch what a test needs. */
export function makeOnboardingAgent(id: string, patch: Partial<OnboardingAgent> = {}): OnboardingAgent {
  return {
    id, name: `Agent ${id.toUpperCase()}`, owner_id: "owner", owner_name: "Owner", owner_comp: null, leg_id: null, leg_name: null,
    manager_name: null, ethos_agency: null, comp: null, active: true, can_follow_up: true, leader: false,
    license: "licensed", license_step: null, has_states: true, stage: "Contracted", contracted: true, on_ethos: true,
    carrier_complete: true, hierarchy_conflict: false, hierarchy_gap: false, mgn_match: true, mgn_conflict: false,
    mgn_sent: true, mgn_unknown: false, mgn_comp: null, mgn_comp_differs: false, mgn_upline_differs: false,
    mgn_updates: 0, mgn_rows: 1, intake_at: null, intake_status: null, review_reason: null, delivery_state: null,
    delivery_at: null, contracted_at: null, contract_sent_at: null, carriers: [], hire_day: "2026-12-01",
    field_due: null, field_day: null, deal_due: null, hire_first_deal: null, first_posted: null, last_posted: null,
    paid_day: null, days_to_first: null, deals_30d: 0, ap_30d: 0, training_complete: null, lead_grant_at: null,
    slack_joined_at: null, onboarding_completed_at: null, communications: [], last_touch_at: null, follow_up_on: null,
    follow_up_note: null, record_day: "2026-12-01",
    ...patch,
  };
}
