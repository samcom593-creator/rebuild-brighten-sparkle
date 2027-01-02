import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Vsl from "@/pages/Vsl";
import { VSL_VIDEO } from "@/lib/vslMedia";
import { LICENSING_VIDEO } from "@/lib/licensingMedia";
import { track } from "@/lib/analytics";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

function Destination() {
  const location = useLocation();
  return <output data-testid="destination">{location.pathname}{location.search}</output>;
}
const renderVsl = (query: string) => render(<MemoryRouter initialEntries={[`/vsl${query}`]}><Routes>
  <Route path="/vsl" element={<Vsl />} />
  <Route path="/apply" element={<Destination />} />
</Routes></MemoryRouter>);
const at = (video: HTMLElement, currentTime: number, duration = 100) => {
  Object.defineProperty(video, "duration", { configurable: true, value: duration });
  Object.defineProperty(video, "currentTime", { configurable: true, writable: true, value: currentTime });
  fireEvent.timeUpdate(video);
};
const marks = () => vi.mocked(track).mock.calls.filter(([name]) => name === "hero_vsl_progress").map(([, props]) => props?.percent);

beforeEach(() => vi.clearAllMocks());

describe("how far the public video was watched, and what comes after it", () => {
  it("records each mark once, and nothing before the length is known", () => {
    renderVsl("?track=licensed-producer");
    const video = screen.getByLabelText(VSL_VIDEO.title);
    at(video, 10, NaN);
    at(video, 24);
    expect(marks()).toEqual([]);
    at(video, 25);
    at(video, 30);
    at(video, 80);
    at(video, 20);
    at(video, 76);
    expect(marks()).toEqual([25, 50, 75]);
    fireEvent.ended(video);
    fireEvent.ended(video);
    expect(marks()).toEqual([25, 50, 75, 100]);
    expect(track).toHaveBeenCalledWith("hero_vsl_progress", { video: "vsl-2026-12-30", position: "vsl", percent: 25 });
  });

  it("offers the application when the video ends, and keeps who sent the visitor", () => {
    renderVsl("?ref=synthetic-agent&track=licensing-roadmap");
    const video = screen.getByLabelText(LICENSING_VIDEO.title);
    expect(screen.queryByRole("link", { name: "Apply now" })).not.toBeInTheDocument();
    fireEvent.ended(video);
    // One apply button at a time: the lower one keeps its space but steps aside.
    expect(screen.getByText("Start my application").closest(".recruiting-vsl-actions")).toHaveClass("invisible");
    fireEvent.click(screen.getByRole("link", { name: "Apply now" }));
    expect(screen.getByTestId("destination")).toHaveTextContent("/apply?ref=synthetic-agent&track=licensing-roadmap");
    expect(track).toHaveBeenCalledWith("hero_cta_click", { position: "vsl_end", cta_label: "Apply now", partner_path: "licensing-roadmap" });
  });

  it("leaves the phone's full-screen player, and clears the card when the video plays again", () => {
    renderVsl("?track=licensed-producer");
    const video = screen.getByLabelText(VSL_VIDEO.title) as HTMLVideoElement;
    const webkitExitFullscreen = vi.fn();
    Object.assign(video, { webkitDisplayingFullscreen: true, webkitExitFullscreen });
    vi.spyOn(video, "load").mockImplementation(() => undefined);
    const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
    fireEvent.ended(video);
    expect(webkitExitFullscreen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Watch again" }));
    expect(play).toHaveBeenCalledOnce();
    fireEvent.play(video);
    expect(screen.queryByRole("link", { name: "Apply now" })).not.toBeInTheDocument();
  });
});
