import type { Database, Json } from "./types";

export interface PendingPolicyNumber {
  deal_id: string;
  client_name: string | null;
  carrier_name: string | null;
  pending_since: string;
  release_at: string;
  released_at: string | null;
  resolved_at: string | null;
  lead_id: string | null;
}

export interface OrientationStatus {
  track: "licensed" | "unlicensed" | null;
  film: "licensed-handoff" | "field-guide" | "licensing-roadmap" | "new-agent-welcome" | null;
  position: number;
  orientation_complete?: boolean;
  sales_complete?: boolean;
  sales_passed_count?: number;
  workspace_eligible?: boolean;
  admitted?: boolean;
  training_required?: boolean;
}

export interface LeadAccessStatus {
  /** Cleared onto the team and not paused by the owner. Nothing else decides it. */
  allowed: boolean;
  workspace_eligible: boolean;
  license_verified: boolean;
  /** Always false since 2026-12-09: a licence is never asked for in front of Leads. */
  license_required: boolean;
  course_complete: boolean;
  /** Always false since 2026-12-09: the sales course is coaching, never a wall. */
  course_required: boolean;
  course_passed_count: number;
  has_recorded_sale: boolean;
  /** Sam or Aisha hid this person's leads from the Lead Manager board. */
  paused_by_owner?: boolean;
}

/** Authored migration contracts kept separate from the generated database snapshot. */
export interface WorkflowFunctions {
  galaxy_lead_access: { Args: undefined; Returns: LeadAccessStatus };
  galaxy_orientation_status: { Args: undefined; Returns: OrientationStatus };
  galaxy_orientation_checkpoint: {
    Args: { p_film: NonNullable<OrientationStatus["film"]>; p_position: number };
    Returns: OrientationStatus;
  };
  training_canonical_self_id: { Args: undefined; Returns: string };
  training_progress_access: { Args: undefined; Returns: Json };
  save_hub_course_progress: {
    Args: { p_course_id: string; p_item_id: string; p_kind: string; p_score?: number; p_passed?: boolean };
    Returns: { item_id: string; kind: string; score: number | null; passed: boolean | null; completed_at: string; attempts: number };
  };
  save_planner_recurring_block: {
    Args: {
      p_id: string; p_occurrence_id: string; p_block_date: string; p_title: string;
      p_start_hour: number; p_end_hour: number; p_category: string;
      p_notes: string | null; p_recurrence: "daily" | "weekly";
    };
    Returns: { template: Database["public"]["Tables"]["recurring_calendar_blocks"]["Row"]; block: Database["public"]["Tables"]["admin_calendar_blocks"]["Row"] };
  };
  social_draft_review: { Args: { p_id: number }; Returns: Json };
  approve_social_draft: { Args: { p_id: number; p_seen_hash: string }; Returns: string };
  social_draft_review_set_status: {
    Args: { p_id: number; p_seen_hash: string; p_status: string }; Returns: string;
  };
  content_queue_review_set_status: {
    Args: { p_content_id: string; p_seen_updated_at: string; p_status: string }; Returns: string;
  };
  my_pending_policy_numbers: { Args: undefined; Returns: PendingPolicyNumber[] };
  complete_pending_policy_number: {
    Args: { p_deal_id: string; p_policy_number: string }; Returns: { dealId: string; policyNumber: string };
  };
  deal_coverage_review_queue: { Args: undefined; Returns: Json };
  decide_deal_coverage_review: {
    Args: { p_review_id: string; p_decision: string; p_reason: string; p_expected_version: number };
    Returns: Json;
  };
  resume_deal_coverage_review: {
    Args: { p_review_id: string; p_expected_version: number }; Returns: Json;
  };
  resolve_deal_coverage_followup: {
    Args: { p_review_id: string; p_expected_version: number; p_resolution: string }; Returns: Json;
  };
}

export type WorkflowRpc = <Name extends keyof WorkflowFunctions>(
  name: Name,
  ...args: WorkflowFunctions[Name]["Args"] extends undefined
    ? [args?: undefined]
    : [args: WorkflowFunctions[Name]["Args"]]
) => PromiseLike<{
  data: WorkflowFunctions[Name]["Returns"] | null;
  error: { message: string } | null;
}>;
