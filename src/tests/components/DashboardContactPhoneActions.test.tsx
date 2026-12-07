import { describe, expect, it } from "vitest";
import { comeBackText, contractingText, dialable } from "@/components/dashboard/DashboardContactActions";

describe("worklist phone actions", () => {
  it("normalises US numbers for tel and sms links", () => {
    expect(dialable("(602) 555-0147")).toBe("+16025550147");
    expect(dialable("1-602-555-0147")).toBe("+16025550147");
    expect(dialable("555-0147")).toBeNull();
    expect(dialable(null)).toBeNull();
  });
  it("writes the come-back text with the login link", () => {
    const text = comeBackText("Cyril Onyia");
    expect(text.startsWith("Hey Cyril,")).toBe(true);
    expect(text).toContain("https://galaxyfinancial.org/login");
    expect(contractingText("Cyril Onyia")).toContain("https://mgnagenthub.com/dashboard");
  });
});
