// One way to read a call script everywhere it shows: the Scripts library, the call screen and Call Lab.
// Sections get a jump bar, branches ("IF YES") stand out, stage directions are quiet, and the client's name is
// filled in where the script says [Client Name]. See src/lib/scriptFormat.ts for how the text is read.
import { useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { parseScript, scriptSections, tokenizeScriptLine, type ScriptToken } from "@/lib/scriptFormat";

interface ScriptBodyProps {
  body: string;
  clientName?: string | null;
  agentName?: string | null;
  /** Smaller type, no jump bar: for short objection answers. */
  compact?: boolean;
  className?: string;
}

function Tokens({ tokens }: { tokens: ScriptToken[] }) {
  return (
    <>
      {tokens.map((t, i) => {
        const key = `${i}-${t.kind}`;
        if (t.kind === "note") return <span key={key} className="italic text-muted-foreground">({t.text})</span>;
        if (t.kind === "client" || t.kind === "agent") return <strong key={key} className="font-semibold text-primary">{t.text}</strong>;
        if (t.kind === "slot") return <span key={key} className="rounded bg-primary/10 px-1 font-medium text-primary">{t.text}</span>;
        return <span key={key}>{t.text}</span>;
      })}
    </>
  );
}

export function ScriptBody({ body, clientName, agentName, compact = false, className }: ScriptBodyProps) {
  const blocks = useMemo(() => parseScript(body), [body]);
  const sections = useMemo(() => scriptSections(blocks), [blocks]);
  const refs = useRef(new Map<string, HTMLElement>());
  const names = { client: clientName?.trim() || null, agent: agentName?.trim() || null };
  const line = (text: string) => <Tokens tokens={tokenizeScriptLine(text, names)} />;

  return (
    <div className={cn("space-y-1", compact ? "text-sm" : "text-[15px]", className)} data-testid="script-body">
      {!compact && sections.length >= 3 && (
        <nav aria-label="Script sections" className="sticky top-0 z-10 -mx-1 mb-2 flex flex-wrap gap-1.5 bg-card/95 px-1 py-2 backdrop-blur">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => refs.current.get(s.id)?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="min-h-8 rounded-full border border-border px-2.5 text-xs font-medium hover:bg-muted"
            >
              {s.text}
            </button>
          ))}
        </nav>
      )}
      {blocks.map((b, i) => {
        const key = `${i}-${b.kind}`;
        switch (b.kind) {
          case "gap":
            return <div key={key} className="h-2" aria-hidden />;
          case "heading":
            return (
              <h3
                key={key}
                id={b.id}
                ref={(el) => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id); }}
                className="scroll-mt-14 border-b border-border/60 pb-1 pt-4 text-sm font-bold uppercase tracking-wide text-foreground first:pt-0"
              >
                {b.text}
                {b.note && <span className="ml-2 text-xs font-normal normal-case tracking-normal text-muted-foreground">({b.note})</span>}
              </h3>
            );
          case "cue":
            return <p key={key} className="rounded-md bg-amber-500/10 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">{line(b.text)}</p>;
          case "branch":
            return (
              <div key={key} className="mt-1 border-l-2 border-primary/60 pl-2.5">
                <p className="text-xs font-bold uppercase tracking-wide text-primary">{b.label}</p>
                {b.text && <p className="leading-relaxed">{line(b.text)}</p>}
              </div>
            );
          case "direction":
            return <p key={key} className="text-sm italic text-muted-foreground">{line(b.text)}</p>;
          case "field":
            return (
              <p key={key} className="flex items-baseline gap-2 text-sm">
                <span className="min-w-24 font-medium">{b.label}</span>
                <span className="flex-1 border-b border-dashed border-border/80 text-muted-foreground">{b.hint || " "}</span>
              </p>
            );
          default:
            return <p key={key} className="leading-relaxed">{line(b.text)}</p>;
        }
      })}
    </div>
  );
}
