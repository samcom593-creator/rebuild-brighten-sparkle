export type MeetingSource = "tab" | "room";

// Only audio enters the recording. A shared tab without an audio track must fail before recording starts.
export async function startMeetingAudio(source: MeetingSource, signal: AbortSignal,
  onFinish: (blob: Blob, reason: string) => void) {
  const inputs: MediaStream[] = [];
  let context: AudioContext | undefined;
  let recorder: MediaRecorder | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let reason = "";

  function cleanup() {
    clearTimeout(limit);
    for (const input of inputs) for (const track of input.getTracks()) track.stop();
    if (context && context.state !== "closed") void context.close();
    signal.removeEventListener("abort", stop);
  }
  function stop() {
    if (recorder?.state === "recording") recorder.stop();
    else cleanup();
  }
  function add(input: MediaStream) {
    inputs.push(input);
    signal.throwIfAborted();
    if (!input.getAudioTracks().some((track) => track.readyState === "live")) {
      throw new Error("Select the call tab and turn on Share tab audio.");
    }
  }

  signal.addEventListener("abort", stop, { once: true });
  try {
    if (source === "tab") {
      const options = { audio: true, video: { displaySurface: "browser" }, selfBrowserSurface: "exclude",
        systemAudio: "exclude", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude" } as DisplayMediaStreamOptions;
      add(await navigator.mediaDevices.getDisplayMedia(options));
      const surface = inputs[0].getVideoTracks()[0]?.getSettings().displaySurface;
      if (surface && surface !== "browser") throw new Error("Select the browser tab that contains your call.");
    }
    add(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false }));
    let audio = inputs[inputs.length - 1];
    if (source === "tab") {
      context = new AudioContext();
      const mix = context.createMediaStreamDestination();
      for (const input of inputs) context.createMediaStreamSource(input).connect(mix);
      await context.resume();
      signal.throwIfAborted();
      audio = mix.stream;
      inputs.push(audio);
    }
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((value) => MediaRecorder.isTypeSupported(value));
    if (!mime) throw new Error("This browser cannot save a supported audio format.");
    recorder = new MediaRecorder(audio, { mimeType: mime, audioBitsPerSecond: 64000 });
    const chunks: Blob[] = [];
    let bytes = 0;
    recorder.ondataavailable = ({ data }) => {
      if (!data.size) return;
      chunks.push(data);
      bytes += data.size;
      if (bytes >= 20 * 1024 * 1024 && recorder?.state === "recording") {
        reason = "The audio file size limit was reached.";
        stop();
      }
    };
    recorder.onstop = () => {
      cleanup();
      if (!signal.aborted) onFinish(new Blob(chunks, { type: mime.split(";")[0] }), reason);
    };
    recorder.onerror = () => { reason = "Audio capture was interrupted."; stop(); };
    for (const input of inputs) {
      for (const track of input.getTracks()) {
        if (track.readyState === "ended") throw new Error("The audio source closed. Select it again.");
        track.addEventListener("ended", () => { reason = "The audio source closed."; stop(); }, { once: true });
      }
    }
    recorder.start(1000);
    limit = setTimeout(() => { reason = "The 30-minute recording limit was reached."; stop(); }, 30 * 60_000);
    return stop;
  } catch (error) {
    cleanup();
    throw error;
  }
}
