import { useMemo } from "react";
import { ArrowRight } from "lucide-react";
import { jumpStepIndex, scriptBlocks, type FillKey, type ScriptBlock, type ScriptPiece } from "@/lib/galaxyScriptBlocks";

type Props = {
  /** The words of one step (or one objection card), exactly as approved. */
  text: string;
  /** The step's heading line, so it shows as the step title. */
  title?: string;
  /** What the call screen knows for the fill-ins ([Client Name], (Agent name) ...). Shown beside the fill-in, never instead of it. */
  fills?: Partial<Record<FillKey, string>>;
  /** Every step's title and short name, so a "TRANSITION TO ..." line can take the agent there in one tap. */
  steps?: { title: string; short: string }[];
  current?: number;
  onJump?: (index: number) => void;
};

function Piece({ p, fills }: { p: ScriptPiece; fills?: Props["fills"] }) {
  if (p.kind === "fill") {
    const value = p.fill ? (fills?.[p.fill] ?? "").trim() : "";
    return <mark className="gsv__fill">{p.text}{value ? <em>{value}</em> : null}</mark>;
  }
  if (p.kind === "cue") return <span className="gsv__cue">{p.text}</span>;
  return <>{p.text}</>;
}

const Pieces = ({ b, fills }: { b: ScriptBlock; fills?: Props["fills"] }) => (
  <>{b.pieces.map((p, i) => <Piece key={i} p={p} fills={fills} /> /* stable-key-allow:pieces-of-fixed-script-text */)}</>
);

/**
 * The approved script, laid out to read on a live call (Sam 12-19). Every word is the approved script's own, in its
 * order: spoken lines are large, "IF YES" style branches carry their condition as a tag, ALL-CAPS orders stand out,
 * directions in brackets are small, and fill-in forms are a short list.
 */
export function GalaxyScriptView({ text, title, fills, steps, current, onJump }: Props) {
  const blocks = useMemo(() => scriptBlocks(text, title), [text, title]);
  const titles = useMemo(() => (steps ?? []).map((s) => s.title), [steps]);
  return (
    <div className="gsv">
      {blocks.map((b) => {
        const gap = b.gap ? " is-gap" : "";
        const to = onJump ? jumpStepIndex(b.jump, titles) : -1;
        const jump = to >= 0 && to !== current && steps ? (
          <button type="button" className="gsv__jump" onClick={() => onJump?.(to)}>
            Go to {steps[to].short}<ArrowRight className="size-3.5" aria-hidden />
          </button>
        ) : null;
        switch (b.kind) {
          case "heading":
            return <h4 key={b.id} className="gsv__heading"><Pieces b={b} fills={fills} /></h4>;
          case "branch":
            return (
              <div key={b.id} className={`gsv__branch${gap}`}>
                <span className="gsv__if">{b.label}</span>
                {b.pieces.length ? <p><Pieces b={b} fills={fills} />{jump}</p> : jump}
              </div>
            );
          case "fields":
            return (
              <dl key={b.id} className={`gsv__fields${gap}`}>
                {(b.fields ?? []).map((f) => <div key={f.label}><dt>{f.label}:</dt><dd>{f.hint}</dd></div>)}
              </dl>
            );
          default:
            return <p key={b.id} className={`gsv__${b.kind}${gap}`}><Pieces b={b} fills={fills} />{jump}</p>;
        }
      })}
    </div>
  );
}
