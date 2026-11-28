import { describe, expect, it } from "vitest";
import {
  parseHealthReport, readHealthLog, summarizeHealth,
} from "../../../supabase/functions/_shared/system-health-report";
import { requestHealthRestart, restartState } from "../../../supabase/functions/_shared/system-health-restart";

const checkedAt = "2026-11-28T15:50:00.000Z";
const db = { service: "Database", status: "healthy", responseTime: 25, message: "Available" };
const cron = { service: "Cron: Digest", status: "restart-requested", responseTime: 0, message: "Waiting" };
const requestedAt = "2026-11-28T15:45:00.000Z";
const request = { requested_at: requestedAt, state: "restart-requested" as const, detail: null };

describe("system health report", () => {
  it("grades the service results and never infers health from missing counts", () => {
    const report = parseHealthReport({ version: 1, checkedAt, results: [db, cron] });
    expect(summarizeHealth(report)).toMatchObject({ status: "restart-requested", recovered: [], warnings: [cron] });
    expect(summarizeHealth(null).status).toBe("unknown");
    expect(() => parseHealthReport({ checkedAt, results: [] })).toThrow();
    expect(() => parseHealthReport({ version: 1, checkedAt, results: [db, db] })).toThrow();
  });

  it("treats legacy down rows as failures and old repair claims as unknown", () => {
    const report = readHealthLog(checkedAt, [db, { ...cron, status: "down" }]);
    expect(summarizeHealth(report).status).toBe("failed");
    const legacy = readHealthLog(checkedAt, [db, { ...cron, status: "healthy", autoFixed: true }]);
    expect(summarizeHealth(legacy)).toMatchObject({ status: "unknown", recovered: [] });
  });
});

describe("system health restarts", () => {
  it("treats an HTTP refusal as a failure and a successful dispatch as unconfirmed", async () => {
    await expect(requestHealthRestart(async () => new Response(null, { status: 503 })))
      .resolves.toBe("Restart request failed with HTTP 503");
    await expect(requestHealthRestart(async () => new Response(null, { status: 202 }))).resolves.toBeNull();
    expect(restartState(request, null, new Date(checkedAt)).status).toBe("restart-requested");
  });

  it("requires a successful job receipt after the request to report recovery", () => {
    expect(restartState(request, { ran_at: "2026-11-28T15:44:00Z", status: "success" }, new Date(checkedAt)).status)
      .toBe("restart-requested");
    expect(restartState(request, { ran_at: checkedAt, status: "error" }, new Date(checkedAt)).status).toBe("failed");
    expect(restartState(request, { ran_at: checkedAt, status: "success" }, new Date(checkedAt)).status).toBe("recovered");
    expect(restartState(request, null, new Date("2026-11-28T16:20:00Z")).status).toBe("failed");
    const refused = { ...request, state: "failed" as const, detail: "HTTP 503" };
    expect(restartState(refused, { ran_at: checkedAt, status: "success" }, new Date(checkedAt)).status).toBe("failed");
  });
});
