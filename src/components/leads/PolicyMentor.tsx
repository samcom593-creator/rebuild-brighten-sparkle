import { useState } from "react";

const paths = {
  unknown: "Ask what the client wants their coverage to do.",
  income: "For income or mortgage protection, compare level term for the years the family needs it.",
  final: "For final expenses, check a permanent whole life quote and when the full benefit begins.",
  permanent: "For lifelong coverage and a sustainable budget, compare an illustrated IUL with guaranteed whole life.",
  accident: "For an accident-only gap, review accidental coverage as a supplement. Illness deaths are excluded.",
};

export function PolicyMentor({ age, monthly, state }: { age?: number | null; monthly?: number | null; state?: string | null }) {
  const [goal, setGoal] = useState<keyof typeof paths>("unknown");
  const [current, setCurrent] = useState(monthly != null && monthly > 0 ? String(monthly) : "");
  const [quote, setQuote] = useState("");
  const [matched, setMatched] = useState(false);
  const choiceAge = age != null && age >= 20 && age <= 65 && !["NY", "NEW YORK"].includes((state ?? "").trim().toUpperCase());
  let note = paths[goal];
  if (choiceAge && goal === "unknown") note = "Ask how long income needs protecting. If temporary, check Ethos Choice term with living benefits.";
  if (choiceAge && goal === "income") note = "Check Choice term with living benefits in the Ethos quoter. If unavailable, check TruStage term.";
  const comparable = matched && Number.isFinite(Number(quote)) && Number(quote) > 0 && Number.isFinite(Number(current)) && Number(current) > 0;
  const higher = comparable && Number(quote) >= Number(current);
  return <details className="my-2 max-w-lg rounded-md border border-border/60 px-3 py-2 text-sm">
    <summary className="cursor-pointer"><strong>Mentor note</strong><span className="ml-2 font-normal">{note}</span></summary>
    <div className="mt-3 space-y-3 border-t pt-3">
      <label className="block">Client’s stated goal
        <select value={goal} className="mt-1 block w-full rounded border bg-background p-2" onChange={e => setGoal(e.target.value as keyof typeof paths)}>
          <option value="unknown">Still asking</option><option value="income">Income or mortgage protection</option>
          <option value="final">Final expenses</option><option value="permanent">Lifelong coverage and cash value</option><option value="accident">Accident-only gap</option>
        </select>
      </label>
      <a className="underline" href="https://agents.ethoslife.com/" target="_blank" rel="noopener noreferrer">Open Ethos to check availability and quote</a>
      <div className="grid grid-cols-2 gap-2">{[
        {label:"Current $/month", value:current, setter:setCurrent},
        {label:"Quoted $/month", value:quote, setter:setQuote},
      ].map(field => <label key={field.label}>{field.label}<input type="number" min="0.01" step="0.01" className="block w-full rounded border bg-background p-2" value={field.value} onChange={e=>{field.setter(e.target.value);setMatched(false);}} /></label>)}</div>
      <label className="flex items-start gap-2"><input type="checkbox" checked={matched} onChange={e=>setMatched(e.target.checked)} />I verified current prices, face amount, coverage type, remaining term, guarantees and riders match.</label>
      {comparable && <div role="status" className="space-y-2">{higher ? <>
        <p><strong>Keep current coverage.</strong> This comparable quote offers no monthly savings.</p>
        <p><strong>Supplement.</strong> Quote a small additional benefit only for a gap the client identifies.</p>
        <p><strong>Lower face amount.</strong> If budget is the priority, show the reduced payout and premium side by side.</p>
      </> : <p>This quote is ${(Number(current) - Number(quote)).toFixed(2)} less per month. Review replacement costs and any new exclusions before considering a change.</p>}</div>}
    </div>
  </details>;
}
