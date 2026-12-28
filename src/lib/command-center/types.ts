// Command Center row and payload shapes. The whole screen is drawn from
// `payload`, a JSON document the publisher builds; a new section is a new key
// here, never a new migration. Nothing in these shapes names a brand.

/** States an agent row can be in. */
export type CcAgentState = "working" | "waiting" | "done" | "stuck";

/** Which engine is running the job. */
export type CcEngine = "Local model" | "Claude";

/** One answerable decision. A button that spends money carries its cost as text. */
export interface CcCardOption {
  label: string;
  cost: string | null;
}

export interface CcCard {
  id: string;
  title: string;
  why: string;
  options: CcCardOption[];
}

export interface CcAgent {
  title: string;
  state: CcAgentState;
  engine: CcEngine;
  progress: string;
  updated_at: string;
}

export interface CcShipped {
  title: string;
  when: string;
  proof_url: string | null;
}

export interface CcRoom {
  label: string;
  path: string;
}

/** Keys in `modules` decide which sections the screen renders. */
export const CC_MODULES = ["decisions", "agents", "shipped", "rooms", "media"] as const;
export type CcModule = (typeof CC_MODULES)[number];

export interface CcCounts {
  working: number;
  waiting_on_you: number;
  shipped_today: number;
  stuck: number;
}

export interface CcPayload {
  generated_at: string;
  counts: CcCounts;
  cards: CcCard[];
  agents: CcAgent[];
  shipped: CcShipped[];
  rooms: CcRoom[];
  media?: { toolbox: unknown[]; pieces: unknown[] };
}

/** The brand block stored on the row; passed to resolveBrand() and read into --cc-accent. */
export interface CcBrand {
  shortName?: string;
  platformName?: string;
  accent?: string;
  /** The row may carry the site's BrandingMode or the publisher's "full". */
  brandingMode?: "apex" | "powered_by" | "white_label" | "full";
}

/** What command_center_get() returns for a row the caller may see. */
export interface CcRow {
  slug: string;
  brand: CcBrand;
  modules: CcModule[];
  payload: CcPayload;
  updated_at: string;
  can_answer: boolean;
  answers: Record<string, string>;
}
