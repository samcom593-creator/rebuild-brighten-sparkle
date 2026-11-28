export const HEALTH_STATES = [
  "unknown", "healthy", "degraded", "failed", "restart-requested", "recovered",
] as const;

export type HealthState = typeof HEALTH_STATES[number];

export interface HealthResult {
  service: string;
  status: HealthState;
  responseTime: number;
  message: string;
  requiresAction?: boolean;
  actionRequired?: string;
}

export interface HealthReport {
  version: 1;
  checkedAt: string;
  results: HealthResult[];
}

export function parseHealthReport(value: unknown): HealthReport {
  if (!value || typeof value !== "object") throw new Error("Health report is missing");
  const report = value as Record<string, unknown>;
  if (report.version !== 1 || typeof report.checkedAt !== "string"
      || !Number.isFinite(Date.parse(report.checkedAt))
      || !Array.isArray(report.results) || report.results.length === 0) {
    throw new Error("Health report has an invalid shape");
  }
  const services = new Set<string>();
  const results = report.results.map((result: unknown): HealthResult => {
    if (!result || typeof result !== "object") throw new Error("Health check result is missing");
    const row = result as Record<string, unknown>;
    if (typeof row.service !== "string" || !row.service.trim() || services.has(row.service)
        || !HEALTH_STATES.some((status) => status === row.status) || typeof row.message !== "string"
        || typeof row.responseTime !== "number" || !Number.isFinite(row.responseTime) || row.responseTime < 0
        || (row.requiresAction !== undefined && typeof row.requiresAction !== "boolean")
        || (row.actionRequired !== undefined && typeof row.actionRequired !== "string")) {
      throw new Error("Health check result has an invalid shape");
    }
    services.add(row.service);
    return row as unknown as HealthResult;
  });
  return { version: 1, checkedAt: report.checkedAt, results };
}

export function summarizeHealth(report: HealthReport | null) {
  const results = report?.results ?? [];
  const failed = results.filter((row) => row.status === "failed");
  const warnings = results.filter((row) => row.status === "degraded" || row.status === "unknown" || row.status === "restart-requested");
  const recovered = results.filter((row) => row.status === "recovered");
  const status: HealthState = failed.length ? "failed"
    : results.some((row) => row.status === "degraded") ? "degraded"
    : results.some((row) => row.status === "restart-requested") ? "restart-requested"
    : !results.length || results.some((row) => row.status === "unknown") ? "unknown"
    : recovered.length ? "recovered" : "healthy";
  return { status, failed, warnings, recovered };
}

export function readHealthLog(checkedAt: unknown, storedResults: unknown): HealthReport {
  const results = Array.isArray(storedResults) ? storedResults.map((value: unknown) => {
    if (!value || typeof value !== "object") return value;
    const row = value as Record<string, unknown>;
    if (typeof row.name === "string" && typeof row.detail === "string") {
      const status = row.status === "critical" ? "failed" : row.status === "warning" ? "degraded"
        : row.status === "ok" ? "healthy" : "unknown";
      return { service: row.name, status, responseTime: 0, message: row.detail };
    }
    // Older repair claims did not verify recovery.
    const status = row.status === "down" ? "failed" : row.autoFixed === true ? "unknown" : row.status;
    return { ...row, status };
  }) : storedResults;
  return parseHealthReport({ version: 1, checkedAt, results });
}
