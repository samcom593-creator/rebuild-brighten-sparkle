import { afterEach, expect, it, vi } from "vitest";
import { startMeetingAudio } from "@/lib/teamMeetingAudio";

afterEach(() => vi.unstubAllGlobals());

it("refuses a browser call with no shared audio and releases the capture", async () => {
  const stop = vi.fn();
  const video = { kind: "video", stop };
  const microphone = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: {
    getDisplayMedia: async () => ({ getTracks: () => [video], getAudioTracks: () => [] }),
    getUserMedia: microphone,
  } });
  const finish = vi.fn();
  await expect(startMeetingAudio("tab", new AbortController().signal, finish)).rejects.toThrow("Share tab audio");
  expect(stop).toHaveBeenCalledTimes(1);
  expect(microphone).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

it("releases a shared call tab if microphone permission is refused", async () => {
  const track = { readyState: "live", stop: vi.fn() };
  vi.stubGlobal("navigator", { mediaDevices: {
    getDisplayMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }),
    getUserMedia: async () => { throw new Error("Permission denied"); },
  } });
  await expect(startMeetingAudio("tab", new AbortController().signal, vi.fn())).rejects.toThrow("Permission denied");
  expect(track.stop).toHaveBeenCalled();
});
