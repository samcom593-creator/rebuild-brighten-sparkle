import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { errorMessage } from "@/lib/queryState";

const outcomes = {
  spoke: "Spoke",
  callback_requested: "Callback requested",
  coming_back: "Coming back",
  not_returning: "Not coming back",
  undecided: "Undecided",
  no_answer: "No answer",
  left_voicemail: "Left voicemail",
  wrong_number: "Wrong number",
} as const;
type Outcome = keyof typeof outcomes;
type CallResult = { id: string; agent_id: string; outcome: Outcome; note: string; recorded_at: string };
const formatTime = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix",
});

function readCall(value: Json, agentId: string): CallResult {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.agent_id !== agentId ||
      typeof value.id !== "string" || typeof value.outcome !== "string" || !Object.keys(outcomes).includes(value.outcome) ||
      typeof value.note !== "string" || typeof value.recorded_at !== "string" || !Number.isFinite(Date.parse(value.recorded_at))) {
    throw new Error("Galaxy could not confirm this call record. Reopen recent calls to check it.");
  }
  return { id: value.id, agent_id: agentId, outcome: value.outcome as Outcome, note: value.note, recorded_at: value.recorded_at };
}

export default function TeamCallLog({ agentId, name, viewer, onClose }: {
  agentId: string; name: string | null; viewer?: string; onClose: () => void;
}) {
  const client = useQueryClient();
  const [outcome, setOutcome] = useState<Outcome | "">("");
  const [note, setNote] = useState("");
  const [id, setId] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState("");
  const key = ["team-call-history", viewer, agentId];
  const history = useQuery({
    queryKey: key, retry: false, staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc("team_dashboard_call_history", { p_agent_id: agentId }).abortSignal(signal);
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Call history could not load.");
      return data.map((entry) => readCall(entry, agentId));
    },
  });
  const save = useMutation({
    mutationFn: async (result: Outcome) => {
      const { data, error } = await supabase.rpc("log_team_dashboard_call", {
        p_id: id, p_agent_id: agentId, p_outcome: result, p_note: note.trim(),
      });
      if (error) throw error;
      const entry = readCall(data, agentId);
      if (entry.id !== id || entry.outcome !== result || entry.note !== note.trim()) {
        throw new Error("Galaxy could not confirm the saved outcome and note. Check recent calls before retrying.");
      }
      return entry;
    },
    onSuccess: (entry) => {
      client.setQueryData<CallResult[]>(key, (prev) => [entry, ...(prev ?? []).filter((item) => item.id !== entry.id)].slice(0, 20));
      void client.invalidateQueries({ queryKey: key });
      const returnDecision = ["coming_back", "not_returning", "undecided"].includes(entry.outcome);
      if (returnDecision) void client.invalidateQueries({ queryKey: ["hire-return-plans", viewer] });
      if (returnDecision || entry.outcome === "spoke" || entry.outcome === "callback_requested") {
        void client.invalidateQueries({ queryKey: ["dashboard-contacts", viewer] });
        void client.invalidateQueries({ queryKey: ["team-checkins", viewer] });
      }
      setSaved(outcomes[entry.outcome] + " saved.");
      setOutcome("");
      setNote("");
      setId(crypto.randomUUID());
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (outcome && !save.isPending) { setSaved(""); save.mutate(outcome); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Log call</DialogTitle>
        <DialogDescription>{name || "Choose an outcome for this call."}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-3">
        <label className="grid gap-1 text-sm font-medium">Call outcome
          <select required value={outcome} disabled={save.isPending} onChange={(e) => { setOutcome(e.target.value as Outcome | ""); setSaved(""); }}
            className="min-h-11 rounded-md border border-input bg-background px-3 text-foreground">
            <option value="" disabled>Choose an outcome</option>
            {Object.entries(outcomes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">Note (optional)
          <Textarea value={note} maxLength={500} disabled={save.isPending} onChange={(e) => setNote(e.target.value)} rows={2} />
        </label>
        <Button type="submit" disabled={!outcome || save.isPending}>{save.isPending ? "Saving…" : "Save call"}</Button>
        {saved && <p role="status" className="text-sm">{saved}</p>}
        {save.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p>}
      </form>
      <section aria-label="Recent calls" className="min-w-0 space-y-2 border-t pt-3">
        <h3 className="font-semibold">Recent calls</h3>
        {history.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading calls…</p> : history.isError ?
          <p role="alert" className="text-sm">Call history unavailable. <button className="underline" onClick={() => void history.refetch()}>Retry</button></p> :
          history.data?.length ? <ul className="divide-y">{history.data.map((entry) => <li key={entry.id} className="py-2 text-sm">
            <div className="flex flex-wrap justify-between gap-x-3"><span className="font-medium">{outcomes[entry.outcome]}</span>
              <time className="text-xs text-muted-foreground" dateTime={entry.recorded_at}>{formatTime.format(Date.parse(entry.recorded_at))} AZ</time></div>
            {entry.note && <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{entry.note}</p>}
          </li>)}</ul> : <p className="text-sm text-muted-foreground">No calls logged yet.</p>}
      </section>
    </DialogContent>
  </Dialog>;
}
