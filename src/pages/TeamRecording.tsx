import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Mic, Phone } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useDashboardContacts } from "@/hooks/useDashboardContacts";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { googleVoiceHref, formatPhoneDisplay } from "@/lib/phone";
import { errorMessage } from "@/lib/queryState";
import { startMeetingAudio, type MeetingSource } from "@/lib/teamMeetingAudio";

const bucket = "team-checkin-audio";
const canRecord = () => typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
const canShareTab = () => Boolean(navigator.mediaDevices?.getDisplayMedia && typeof AudioContext !== "undefined");

export default function TeamRecording() {
  const [params] = useSearchParams();
  const id = params.get("person") ?? "";
  const { user } = useAuth();
  const contacts = useDashboardContacts(user?.id, id ? [id] : []);
  const card = contacts.data?.[id];
  return <main className="mx-auto max-w-2xl space-y-4 px-4 py-8">
    <header>
      <h1 className="text-2xl font-semibold">Record check-in</h1>
      {card?.name && <p className="mt-1 text-lg text-muted-foreground">{card.name}</p>}
    </header>
    {card && !card.contact_block && user ? <MeetingRecorder key={user.id + id} owner={user.id} agent={id} phone={card.phone} /> :
      <p role="status">{id && user && contacts.isPending ? "Loading check-in…" : card?.contact_block ?? "This check-in is unavailable."}
        {contacts.isError && <Button variant="link" onClick={() => void contacts.refetch()}>Retry</Button>}
      </p>}
  </main>;
}

interface Take { blob: Blob; url: string; filename: string }
function MeetingRecorder({ owner, agent, phone }: { owner: string; agent: string; phone: string | null }) {
  const [source, setSource] = useState<MeetingSource>(() => canShareTab() ? "tab" : "room");
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<"idle" | "starting" | "recording" | "saving">("idle");
  const [notice, setNotice] = useState("");
  const [take, setTake] = useState<Take>();
  const [saved, setSaved] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [playback, setPlayback] = useState("");
  const [playError, setPlayError] = useState("");
  const abort = useRef<AbortController>();
  const stop = useRef<() => void>();
  const client = useQueryClient();
  const directory = owner + "/" + agent;
  const key = ["team-recordings", owner, agent];
  const recordings = useQuery({
    queryKey: key, retry: false, refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(bucket).list(directory, {
        limit: 20, sortBy: { column: "created_at", order: "desc" },
      });
      if (error) throw error;
      return data.filter((file) => file.id);
    },
  });
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => () => { if (take) URL.revokeObjectURL(take.url); }, [take]);
  useEffect(() => {
    if (phase === "idle" && (!take || saved)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase, take, saved]);

  async function start() {
    if (!consent || phase !== "idle" || (take && !saved)) return;
    const controller = new AbortController();
    abort.current = controller;
    setPhase("starting");
    setNotice("");
    try {
      stop.current = await startMeetingAudio(source, controller.signal, (blob, reason) => {
        setPhase("idle");
        setConsent(false);
        setConfirmDiscard(false);
        if (!blob.size) { setNotice("No audio was captured. Check your source and try again."); return; }
        const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
        setTake({ blob, url: URL.createObjectURL(blob), filename: crypto.randomUUID() + "." + ext });
        setSaved(false);
        setNotice([reason, "Listen back, then save or download your recording."].filter(Boolean).join(" "));
      });
      if (!controller.signal.aborted) { setPhase("recording"); setTake(undefined); setSaved(false); }
    } catch (error) {
      if (!controller.signal.aborted) { setPhase("idle"); setNotice(errorMessage(error, "Capture could not start. Check your microphone and sharing permissions.")); }
    }
  }
  async function save() {
    if (!take || saved || phase !== "idle") return;
    setPhase("saving");
    setNotice("");
    const storage = supabase.storage.from(bucket);
    const path = directory + "/" + take.filename;
    try {
      const upload = await storage.upload(path, take.blob, { contentType: take.blob.type, upsert: false });
      // A lost confirmation can leave our exact object already stored. Always read its size before claiming success.
      const info = await storage.info(path);
      if (info.error || Number(info.data?.size ?? info.data?.metadata?.size) !== take.blob.size) {
        throw upload.error ?? info.error ?? new Error("Stored audio size could not be confirmed.");
      }
      setSaved(true);
      setNotice("Saved to your private Galaxy recordings.");
      void client.invalidateQueries({ queryKey: key });
    } catch (error) { setNotice(errorMessage(error) + " Your recording is still available to download or retry."); }
    finally { setPhase("idle"); }
  }
  async function play(filename: string) {
    setPlayError("");
    setPlayback("");
    try {
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(directory + "/" + filename, 3600);
      if (error || !data?.signedUrl) throw new Error("Playback could not be opened.");
      setPlayback(data.signedUrl);
    } catch { setPlayError("Playback could not be opened. Try again."); }
  }
  const calling = googleVoiceHref(phone);
  return <>
    <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6" aria-label="Capture audio">
      {calling && <Button asChild variant="outline"><a href={calling} rel="noopener noreferrer" target="_blank">
        <Phone className="mr-2 size-4" />Call {formatPhoneDisplay(phone)} in Google Voice</a></Button>}
      <label className="grid gap-1 text-sm font-medium">Audio source
        <select className="min-h-11 rounded-md border border-input bg-background px-3" value={source} disabled={phase !== "idle"}
          onChange={(e) => setSource(e.target.value as MeetingSource)}>
          <option value="tab" disabled={!canShareTab()}>Call tab and microphone</option>
          <option value="room">In-person microphone</option>
        </select>
      </label>
      <p className="text-sm text-muted-foreground">{source === "tab"
        ? "Open your call in a separate tab. When recording starts, select that tab and enable tab audio to capture both voices."
        : "Use this for a conversation in the room. A phone call on this device needs a separate audio source."}</p>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={consent} disabled={phase !== "idle"}
        onChange={(e) => setConsent(e.target.checked)} />Everyone on this check-in agreed to be recorded.</label>
      {!canRecord() && <p role="status">Audio recording is unavailable in this browser.</p>}
      {phase === "recording" ? <Button onClick={() => stop.current?.()}>Stop recording</Button> :
        <Button disabled={!canRecord() || !consent || phase !== "idle" || (!!take && !saved)} onClick={() => void start()}>
          <Mic className="mr-2 size-4" />{phase === "starting" ? "Waiting for audio…" : "Start recording"}</Button>}
      {phase === "recording" && <p role="status" className="text-sm font-semibold text-primary">Recording audio · 30-minute maximum</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {take && <div className="space-y-2 border-t pt-3">
        <audio controls src={take.url} className="w-full" aria-label="Review this recording" />
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void save()} disabled={saved || phase !== "idle"}>{saved ? "Saved in Galaxy" : phase === "saving" ? "Saving…" : "Save in Galaxy"}</Button>
          <Button asChild variant="outline"><a href={take.url} download={"check-in-" + take.filename}><Download className="mr-2 size-4" />Download audio</a></Button>
          {!saved && !confirmDiscard && <Button variant="ghost" disabled={phase !== "idle"} onClick={() => setConfirmDiscard(true)}>Discard</Button>}
        </div>
        {confirmDiscard && !saved && <div className="space-y-1">
          <p className="text-sm">Discard this unsaved recording?</p>
          <Button variant="outline" disabled={phase !== "idle"} onClick={() => setConfirmDiscard(false)}>Keep recording</Button>
          <Button variant="ghost" disabled={phase !== "idle"} onClick={() => { setTake(undefined); setConfirmDiscard(false); setNotice(""); }}>Discard recording</Button>
        </div>}
      </div>}
    </section>
    <section aria-label="Saved recordings" className="rounded-xl border border-border bg-card p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Your saved recordings</h2>
      <p className="my-1 text-sm text-muted-foreground">Your 20 most recent recordings for this person.</p>
      {recordings.isError ? <p role="alert">Recordings unavailable. <Button variant="link" onClick={() => void recordings.refetch()}>Retry</Button></p> :
        recordings.isPending ? <p role="status">Loading recordings…</p> : recordings.data?.length ?
          <ul className="divide-y">{recordings.data.map((file) => <li key={file.id}><button className="min-h-11 text-sm font-medium text-primary"
            onClick={() => void play(file.name)}>Play · {new Date(file.created_at).toLocaleString()}</button></li>)}</ul> :
          <p className="mt-3 text-sm">No saved recordings yet.</p>}
      {playError && <p role="alert">{playError}</p>}
      {playback && <audio controls autoPlay onError={() => setPlayError("Playback failed. Select the recording again to retry.")} src={playback} className="mt-2 w-full" aria-label="Saved check-in playback" />}
    </section>
  </>;
}
