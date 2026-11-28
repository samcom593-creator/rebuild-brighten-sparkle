import type { HealthState } from "./system-health-report.ts";

interface RestartRequest {
  requested_at: string;
  state: "restart-requested" | "failed" | "recovered";
  detail: string | null;
}

interface JobRun {
  ran_at: string;
  status: string;
}

export function restartState(request: RestartRequest, run: JobRun | null, now: Date): {
  status: Extract<HealthState, "restart-requested" | "failed" | "recovered">;
  message: string;
} {
  if (request.state === "failed") return { status: "failed", message: request.detail ?? "Restart failed" };
  if (request.state === "recovered") {
    return { status: "recovered", message: request.detail ?? "Recovery confirmed" };
  }
  const requestedAt = Date.parse(request.requested_at);
  if (run && Date.parse(run.ran_at) >= requestedAt) {
    if (run.status === "success") return { status: "recovered", message: `Successful run confirmed at ${run.ran_at}` };
    return { status: "failed", message: "The follow-up job run reported a failure" };
  }
  if (now.getTime() - requestedAt >= 30 * 60_000) {
    return { status: "failed", message: "No successful run was recorded within 30 minutes of the request" };
  }
  return { status: "restart-requested", message: "Awaiting a successful run after the restart request" };
}

export async function requestHealthRestart(send: () => Promise<Response>): Promise<string | null> {
  try {
    const response = await send();
    await response.body?.cancel();
    return response.ok ? null : `Restart request failed with HTTP ${response.status}`;
  } catch (error) {
    return `Restart request failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}
