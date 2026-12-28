import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircleQuestion, Send } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Sam, 2026-12-08: the "ask questions bot" applicants reach from every ladder email
// (/status/<id>#ask). Answers come from applicant-ask; anything it can't answer goes to
// recruiting staff in Slack and the applicant is told a person will follow up.

type Msg = { id: number; from: "me" | "bot"; text: string };
let seq = 0;

const SUGGESTED = [
  "How long does getting licensed take?",
  "What do I do after I finish the course?",
  "How do I book my state exam?",
  "What happens once I'm licensed?",
];

export function ApplicantAskBot({ applicationId }: { applicationId: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.location.hash === "#ask") setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth" }), 400);

  }, [applicationId]);

  async function ask(text: string) {
    const question = text.trim();
    if (question.length < 3 || busy) return;
    setMsgs((m) => [...m, { id: ++seq, from: "me", text: question }]);
    setQ("");
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("applicant-ask", {
      body: { action: "ask", applicationId, question },
    });
    setBusy(false);
    const answer = !error && data?.answer
      ? String(data.answer) + (data.escalated ? "\n\nA recruiter has your question too." : "")
      : "Licensing help is temporarily unavailable. Try again in a moment.";
    setMsgs((m) => [...m, { id: ++seq, from: "bot", text: answer }]);
  }

  return (
    <div id="ask" ref={ref} className="space-y-4 scroll-mt-6">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageCircleQuestion className="h-4 w-4" /> Ask anything about getting licensed
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {msgs.length === 0 && (
            <div className="flex flex-wrap gap-2">
              {SUGGESTED.map((s) => (
                <Button key={s} variant="outline" size="sm" className="h-auto whitespace-normal text-left" onClick={() => ask(s)}>
                  {s}
                </Button>
              ))}
            </div>
          )}
          {msgs.length > 0 && (
            <div className="max-h-80 space-y-2 overflow-y-auto" aria-live="polite">
              {msgs.map((m) => (
                <div
                  key={m.id}
                  className={`whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${m.from === "me" ? "ml-8 bg-red-600 text-white" : "mr-8 bg-muted"}`}
                >
                  {m.text}
                </div>
              ))}
              {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            </div>
          )}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type your question" maxLength={500} />
            <Button type="submit" disabled={busy || q.trim().length < 3} aria-label="Send question">
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
