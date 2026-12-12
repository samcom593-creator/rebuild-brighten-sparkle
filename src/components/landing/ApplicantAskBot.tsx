import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircleQuestion, Send, TrendingUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SCHEDULING_LINKS } from "@/lib/apexConfig";

// Sam, 2026-12-08: the "ask questions bot" applicants reach from every ladder email
// (/status/<id>#ask). Answers come from applicant-ask; anything it can't answer goes to
// recruiting staff in Slack and the applicant is told a person will follow up.

type Win = { first_name: string; days: number; alp: number };
type Msg = { id: number; from: "me" | "bot"; text: string };
let seq = 0;

const SUGGESTED = [
  "How long does getting licensed take?",
  "What do I do after I finish the course?",
  "How do I book my state exam?",
  "What happens once I'm licensed?",
];

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export function ApplicantAskBot({ applicationId }: { applicationId: string }) {
  const [wins, setWins] = useState<Win[]>([]);
  const [quote, setQuote] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    supabase.functions
      .invoke("applicant-ask", { body: { action: "wins", applicationId } })
      .then(({ data }) => {
        if (!live || !data) return;
        setWins(Array.isArray(data.wins) ? data.wins : []);
        setQuote(typeof data.quote === "string" ? data.quote : null);
      });
    if (window.location.hash === "#ask") setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth" }), 400);
    return () => { live = false; };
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
      : `Couldn't reach the assistant right now. Book a licensing call: ${SCHEDULING_LINKS.licensing}`;
    setMsgs((m) => [...m, { id: ++seq, from: "bot", text: answer }]);
  }

  return (
    <div id="ask" ref={ref} className="space-y-4 scroll-mt-6">
      {wins.length > 0 && (
        <Card className="border-red-600/40">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-red-600" /> New Galaxy agents getting paid right now
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {wins.map((w) => (
              <p key={w.first_name + w.days}>
                <b>{w.first_name}</b> got licensed {w.days} days ago and has already written <b>{money(w.alp)}</b>.
              </p>
            ))}
            {quote && <p className="pt-2 italic text-muted-foreground">{quote}</p>}
          </CardContent>
        </Card>
      )}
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
