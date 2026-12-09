import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RESOURCE_VIDEO_SECTIONS, RESOURCE_VOICES, VideoLibraryTab } from "@/components/training/VideoLibraryTab";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";

// Sam 2026-12-09: Resources is video first, and carries no dialer how-to while the dialer is being replaced.
it("leads with the onboarding video and lists every section", () => {
  render(<VideoLibraryTab onOpenTab={() => undefined} />);
  const videos = screen.getAllByTestId("resource-video");
  expect(videos.length).toBe(RESOURCE_VIDEO_SECTIONS.reduce((count, section) => count + section.videos.length, 0));
  expect(videos[0]).toHaveTextContent(ONBOARDING_VIDEO.title);
  for (const title of ["Start here", "Team briefings", "Sell", "From the team", "More to study"]) {
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
  }
  expect(screen.getAllByTestId("resource-voice")).toHaveLength(RESOURCE_VOICES.length);
});

it("has no dialer how-to and loads nothing until a video is played", () => {
  const { container } = render(<VideoLibraryTab onOpenTab={() => undefined} />);
  const everything = JSON.stringify(RESOURCE_VIDEO_SECTIONS) + container.textContent;
  expect(everything).not.toMatch(/readymode|dialer|dialing/i);
  for (const media of container.querySelectorAll("video, audio")) expect(media).toHaveAttribute("preload", "none");
});

it("jumps to the call and script tabs", () => {
  const open = vi.fn();
  render(<VideoLibraryTab onOpenTab={open} />);
  fireEvent.click(screen.getByRole("button", { name: /Top calls/ }));
  fireEvent.click(screen.getByRole("button", { name: /Scripts and guides/ }));
  expect(open.mock.calls).toEqual([["calls"], ["library"]]);
});
