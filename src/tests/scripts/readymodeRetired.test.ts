import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * ReadyMode closed our account on 2026-12-10. For a week the site still showed agents a ReadyMode login, told new
 * hires to set it up, and told anyone without a Galaxy seat to "keep dialing where you dial today".
 * These files are what agents and new hires read, so none of them may send a person to the old dialer.
 */
const AGENT_FACING = [
  "src/pages/GalaxyDialer.tsx",
  "src/pages/AgentCommandDashboard.tsx",
  "src/pages/HelpCenter.tsx",
  "src/pages/AgentHandbook.tsx",
  "src/pages/ResourcesLicensing.tsx",
  "src/pages/CourseCatalog.tsx",
  "src/lib/onboardingMedia.ts",
  "src/lib/vslMedia.ts",
  "src/lib/licensingMedia.ts",
  "src/lib/resourceAnswers.ts",
  "src/pages/Vsl.tsx",
  "src/pages/Resources.tsx",
  "src/pages/CallCenter.tsx",
  "src/components/training/VideoLibraryTab.tsx",
  "src/components/dashboard/ProducerWorkspaceCard.tsx",
  "src/components/dashboard/AgentOnboardingStepper.tsx",
  "supabase/functions/send-agent-onboarding-email/index.ts",
  "supabase/functions/welcome-new-agent/index.ts",
  "supabase/functions/send-licensing-instructions/index.ts",
];
/** Comments may keep the history; only code and copy count. */
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("ReadyMode stays retired for agents", () => {
  it.each(AGENT_FACING)("%s never names ReadyMode", (file) => {
    expect(withoutComments(readFileSync(file, "utf8"))).not.toMatch(/ready ?mode/i);
  });

  // 2026-12-30: a new hire still believed we used ReadyMode because the recruiting film and two lessons said so.
  it("no film's spoken words name the old dialer or its screens", () => {
    for (const file of readdirSync("public/captions").filter((name) => name.endsWith(".vtt"))) {
      expect(readFileSync(`public/captions/${file}`, "utf8"), file).not.toMatch(/ready ?mode|background dialing|on break\b|move to ready/i);
    }
  });

  it("links to the closed ReadyMode site from owner-only pages at most", () => {
    const files = execFileSync("git", ["grep", "-lE", "https://[a-z]+\\.readymode\\.com", "--", "src", ":!src/tests", ":!src/data", ":!src/integrations"], { encoding: "utf8" })
      .split("\n").filter(Boolean);
    const ownerOnly = ["src/pages/ReadyModeIntegration.tsx", "src/pages/DialerCommands.tsx", "src/pages/admin/SamHQ.tsx"];
    expect(files.filter((f) => !ownerOnly.includes(f))).toEqual([]);
  });

  it("tells an agent whose seat is off who to ask, not to dial somewhere else", () => {
    const page = readFileSync("src/pages/GalaxyDialer.tsx", "utf8");
    expect(page).not.toContain("where you dial today");
    expect(page).toContain("Your dialer seat is not on.");
    expect(page).toContain("/dashboard/help?tab=desk");
  });
});
