// Command Center row and payload shapes. The whole screen is drawn from
// `payload`, a JSON document the publisher builds; a new section is a new key
// here, never a new migration. Nothing in these shapes names a brand.

import type { BrandingMode } from "@/config/brand";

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

/** One tool the workforce can use, under the job it does. The cost is a few plain words. */
export interface CcTool {
  job: string;
  name: string;
  used_for: string;
  cost: string;
}

/** One format the workforce can make: what it proves and where it stands. */
export interface CcPiece {
  name: string;
  proves: string;
  status: string;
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
  media?: { toolbox: CcTool[]; pieces: CcPiece[] };
}

/** The brand block stored on the row; passed to resolveBrand() and read into --cc-accent. */
export interface CcBrand {
  shortName?: string;
  platformName?: string;
  accent?: string;
  brandingMode?: BrandingMode;
}

/** What command_center_get() returns for a row the caller may see. */
export interface CcRow {
  slug: string;
  brand: CcBrand;
  modules: CcModule[];
  /** A row set up but not yet published holds `{}`. */
  payload: Partial<CcPayload>;
  updated_at: string;
  can_answer: boolean;
  answers: Record<string, string>;
}
