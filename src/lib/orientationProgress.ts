import { supabase } from "@/integrations/supabase/client";
import type { OrientationStatus, WorkflowRpc } from "@/integrations/supabase/workflow-rpcs";
import { LICENSING_VIDEO } from "@/lib/licensingMedia";
import { FIELD_GUIDE, LICENSED_HANDOFF, ONBOARDING_VIDEO } from "@/lib/onboardingMedia";

export const orientationFilms = {
  "licensed-handoff": LICENSED_HANDOFF,
  "field-guide": FIELD_GUIDE,
  "licensing-roadmap": LICENSING_VIDEO,
  "new-agent-welcome": ONBOARDING_VIDEO,
} as const;
export type OrientationFilm = keyof typeof orientationFilms;
export type { OrientationStatus };

function parseStatus(value: unknown): OrientationStatus {
  const status = value as Partial<OrientationStatus> | null;
  if (!status || (status.track !== null && status.track !== "licensed" && status.track !== "unlicensed") ||
      !(status.film === null || (typeof status.film === "string" && Object.prototype.hasOwnProperty.call(orientationFilms, status.film))) ||
      !Number.isSafeInteger(status.position) || (status.position ?? -1) < 0) {
    throw new Error("Galaxy could not verify your onboarding progress.");
  }
  return status as OrientationStatus;
}

export async function readOrientation(): Promise<OrientationStatus> {
  const { data, error } = await (supabase.rpc as unknown as WorkflowRpc)("galaxy_orientation_status");
  if (error) throw new Error(error.message);
  return parseStatus(data);
}

export async function saveOrientation(film: OrientationFilm, position: number): Promise<OrientationStatus> {
  const { data, error } = await (supabase.rpc as unknown as WorkflowRpc)("galaxy_orientation_checkpoint", { p_film: film, p_position: position });
  if (error) throw new Error(error.message);
  return parseStatus(data);
}
