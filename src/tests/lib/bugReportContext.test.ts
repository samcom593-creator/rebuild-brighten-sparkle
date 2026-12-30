import { beforeEach, describe, expect, it } from "vitest";
import {
  bugReportDetails,
  bugReportSubject,
  describeDevice,
  readBugReportContext,
  rememberError,
  rememberPage,
} from "@/lib/bugReportContext";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1";
const CHROMEBOOK = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("bug report context", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("remembers the page a person came from, never the Help page itself", () => {
    rememberPage("/dashboard/my-leads");
    rememberPage("/dashboard/help");
    expect(readBugReportContext().page).toBe("/dashboard/my-leads");
  });

  it("names the device the way a person would", () => {
    expect(describeDevice(IPHONE)).toBe("iPhone, Safari");
    expect(describeDevice(CHROMEBOOK)).toBe("Chromebook, Chrome");
  });

  it("attaches the page, device, build and last crash under the person's own words", () => {
    rememberError("Cannot read properties of undefined (reading 'default')");
    const context = { ...readBugReportContext(), device: "iPhone, Safari", build: "abc123" };
    const details = bugReportDetails("  The link said invalid.  ", "/hire/abc", context);
    expect(details.startsWith("The link said invalid.\n")).toBe(true);
    expect(details).toContain("Page: /hire/abc");
    expect(details).toContain("Device: iPhone, Safari");
    expect(details).toContain("App build: abc123");
    expect(details).toContain("Last error: Cannot read properties of undefined (reading 'default')");
  });

  it("stays inside what the support queue accepts", () => {
    const context = { page: "", device: "Mac, Chrome", build: "abc123", lastError: null };
    expect(bugReportDetails("x".repeat(9000), "", context).length).toBeLessThanOrEqual(5000);
    expect(bugReportSubject("p".repeat(400)).length).toBeLessThanOrEqual(160);
    expect(bugReportSubject("  ")).toBe("Bug report: page not given");
  });
});
