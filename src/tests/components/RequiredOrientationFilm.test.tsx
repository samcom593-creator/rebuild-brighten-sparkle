import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RequiredOrientationFilm } from "@/components/onboarding/RequiredOrientationFilm";
import { saveOrientation } from "@/lib/orientationProgress";

vi.mock("@/lib/orientationProgress", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/orientationProgress")>(), saveOrientation: vi.fn(),
}));

function player(start = 0) {
  const advance = vi.fn();
  render(<RequiredOrientationFilm film="field-guide" start={start} onAdvance={advance} />);
  const video = screen.getByLabelText("Your first Galaxy shift") as HTMLVideoElement;
  vi.spyOn(video, "pause").mockImplementation(() => { fireEvent.pause(video); });
  Object.defineProperty(video, "duration", { value: 138.433, configurable: true });
  fireEvent.loadedMetadata(video);
  return { video, advance };
}

function watchedTo(video: HTMLVideoElement, position: number) {
  Object.defineProperty(video, "played", {
    value: { length: 1, start: () => 0, end: () => position }, configurable: true,
  });
  video.currentTime = position;
}

describe("required onboarding playback", () => {
  beforeEach(() => vi.clearAllMocks());
  it("resumes where Galaxy saved and does not credit a forward seek or an empty end event", () => {
    const { video, advance } = player(19);
    expect(video.currentTime).toBe(19);
    video.currentTime = 138;
    fireEvent.seeking(video);
    fireEvent.seeked(video);
    expect(video.currentTime).toBe(19);
    fireEvent.ended(video);
    expect(saveOrientation).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
  });

  it("retries the full final second and opens the workspace only after the server confirms", async () => {
    vi.mocked(saveOrientation).mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ film: null, track: "licensed", position: 0 });
    const { video, advance } = player(135);
    watchedTo(video, video.duration);
    fireEvent.ended(video);
    await screen.findByRole("button", { name: "Retry saving progress" });
    expect(advance).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry saving progress" }));
    await waitFor(() => expect(advance).toHaveBeenCalledWith({ film: null, track: "licensed", position: 0 }));
    expect(vi.mocked(saveOrientation).mock.calls).toEqual([["field-guide", 139], ["field-guide", 139]]);
  });
});
