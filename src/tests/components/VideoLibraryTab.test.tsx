import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RESOURCE_VIDEO_SECTIONS, RESOURCE_VOICES, VideoLibraryTab } from "@/components/training/VideoLibraryTab";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";

// Sam 2026-12-09: Resources is video first. Since 2026-12-30 the dialer lessons are back, on Galaxy Dialer.
it("leads with the onboarding video and lists every section", () => {
  render(<VideoLibraryTab onOpenTab={() => undefined} />);
  const videos = screen.getAllByTestId("resource-video");
  expect(videos.length).toBe(RESOURCE_VIDEO_SECTIONS.reduce((count, section) => count + section.videos.length, 0));
  expect(videos[0]).toHaveTextContent(ONBOARDING_VIDEO.title);
  for (const title of ["Start here", "Dial", "Sell", "From the team", "More to study"]) {
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
  }
  expect(screen.getAllByTestId("resource-voice")).toHaveLength(RESOURCE_VOICES.length);
});

it("teaches Galaxy Dialer only, loads no video until played, and shows the team clips' length", () => {
  const { container } = render(<VideoLibraryTab onOpenTab={() => undefined} />);
  const everything = JSON.stringify(RESOURCE_VIDEO_SECTIONS) + container.textContent;
  expect(everything).toContain("Galaxy Dialer");
  expect(everything).not.toMatch(/ready ?mode|in pilot/i);
  for (const media of container.querySelectorAll("video")) expect(media).toHaveAttribute("preload", "none");
  // The two team clips are small; without their length loaded the player read "0:00 / 0:00" and looked broken (12-09).
  for (const media of container.querySelectorAll("audio")) expect(media).toHaveAttribute("preload", "metadata");
});

it("jumps to the call and script tabs", () => {
  const open = vi.fn();
  render(<VideoLibraryTab onOpenTab={open} />);
  fireEvent.click(screen.getByRole("button", { name: /Top calls/ }));
  fireEvent.click(screen.getByRole("button", { name: /Scripts and guides/ }));
  expect(open.mock.calls).toEqual([["calls"], ["library"]]);
});
