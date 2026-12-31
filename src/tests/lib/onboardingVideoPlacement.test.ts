import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

describe("new-agent onboarding video placement", () => {
  it("uses the current get-licensed video everywhere", () => {
    const media = read("src/lib/licensingMedia.ts");
    expect(media).toContain("galaxy-orientation/2026-12-31");
    expect(media).toContain('durationLabel: "1:54"');
    expect(media).toContain("durationSeconds: 114");

    for (const page of [
      "src/components/onboarding/ApplicantHome.tsx",
      "src/components/landing/ApplicationConfirmationV2.tsx",
      "src/pages/UnlicensedOverview.tsx",
    ]) {
      expect(read(page)).not.toContain("six-minute");
    }
  });

  it("releases the canonical hosted media", () => {
    const media = read("src/lib/onboardingMedia.ts");
    // 2026-12-30: re-cut for Galaxy Dialer; the fallback is a smaller copy of the same film, never the old clip.
    expect(media).toContain("galaxy-onboarding.mp4");
    expect(media).toContain("galaxy-onboarding.jpg");
    expect(media).toContain('backupSrc: "/media/agent-training/2026-12-30/galaxy-onboarding.mp4"');
    expect(media).toMatch(/ready:\s*true/);
  });

  it("puts onboarding after the licensing walkthrough for unlicensed applicants", () => {
    const page = read("src/pages/GetLicensed.tsx");
    expect(page.indexOf('id="licensing-video"')).toBeLessThan(
      page.indexOf('id="galaxy-onboarding"'),
    );
    expect(page).toContain("onEnded={startOnboardingVideo}");

    const join = read("src/pages/JoinLink.tsx");
    expect(join).toContain("#licensing-video");
    expect(join).not.toContain("PostSubmitOnboardingVideo");
  });

  it("plays onboarding immediately after a hire activates", () => {
    const hire = read("src/pages/HireLink.tsx");
    expect(hire).toContain("PostSubmitOnboardingVideo");
    expect(hire).toContain("onboardingPlayerRef.current?.start(nextUrl)");
  });

  it("keeps the video discoverable from the training index", () => {
    const training = read("src/pages/TrainingIndex.tsx");
    expect(training).toContain('href: FIELD_GUIDE.path');
    expect(read('src/lib/onboardingMedia.ts')).toContain('/dashboard/training/sales-course#field-guide');
  });

  it("shows the what-to-tap walkthroughs first where new hires land", async () => {
    const { LICENSED_FIRST_TAPS, UNLICENSED_FIRST_TAPS } = await import("@/lib/onboardingMedia");
    for (const film of [UNLICENSED_FIRST_TAPS, LICENSED_FIRST_TAPS]) {
      expect(film.src).toMatch(/^https:.+\/galaxy-orientation\/2026-12-30\/.+\.mp4$/);
      expect(existsSync(resolve(ROOT, "public" + film.captions.split("?")[0]))).toBe(true);
    }
    expect(read("src/pages/GetLicensed.tsx")).toContain("UNLICENSED_FIRST_TAPS");
    expect(read("src/components/onboarding/ApplicantHome.tsx")).toContain("UNLICENSED_FIRST_TAPS");
    expect(read("src/components/onboarding/AgentTrainingVideo.tsx")).toContain("<TapWalkthroughVideo film={LICENSED_FIRST_TAPS} />");
    expect(read("src/components/onboarding/TapWalkthroughVideo.tsx")).toContain("Watch first: what to tap");
  });
});
