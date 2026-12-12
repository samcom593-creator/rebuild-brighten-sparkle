import { useState } from "react";
import { Flag, Headphones, RotateCcw } from "lucide-react";
import "./dialer-warmup.css";

const rounds = [
  { question: "Where do you find the leads assigned to you?", options: ["My Leads", "The agency leaderboard", "Team map"], answer: 0, reason: "My Leads is your personal worklist." },
  { question: "A prospect asks you to call tomorrow. What should you save?", options: ["A posted deal", "A callback with the agreed time", "A completed sale"], answer: 1, reason: "A dated callback gives you a clear next action." },
  { question: "Which figure measures a producer’s sales on the leaderboard?", options: ["Calls attempted", "Time signed in", "Posted annual premium"], answer: 2, reason: "The sales board ranks posted annual premium." },
];

export function DialerWarmup() {
  const [started, setStarted] = useState(false);
  const [answers, setAnswers] = useState<number[]>([]);
  const [step, setStep] = useState(0);
  const round = rounds[step];
  const choice = answers[step];
  const complete = step === rounds.length;
  const score = answers.filter((answer, i) => answer === rounds[i].answer).length;
  function restart() { setAnswers([]); setStep(0); setStarted(true); }
  return <section className="dialer-warmup" aria-label="Dialer warm-up">
    <header><Headphones size={20} aria-hidden="true" /><h2>Dialer warm-up</h2></header>
    {!started ? <div className="dialer-warmup__start"><p>Practice three decisions before your first call.</p><button type="button" onClick={restart}>Start practice</button></div>
      : complete ? <div className="dialer-warmup__start"><p role="status"><Flag size={16} aria-hidden="true" /> Practice complete · {score} of {rounds.length} correct</p>
        <button type="button" onClick={restart}><RotateCcw size={15} />Play again</button></div>
      : <div className="dialer-warmup__round" key={step}>
        <p className="dialer-warmup__count">Question {step + 1} of {rounds.length}</p>
        <h3>{round.question}</h3>
        <div className="dialer-warmup__choices">{round.options.map((option, index) =>
          <button type="button" key={option} disabled={choice !== undefined} data-correct={choice !== undefined && index === round.answer || undefined}
            onClick={() => setAnswers([...answers, index])}>{option}</button>)}</div>
        {choice !== undefined && <div className="dialer-warmup__start"><p role="status">{choice === round.answer ? "Correct. " : "The answer is " + round.options[round.answer] + ". "}{round.reason}</p>
          <button type="button" onClick={() => setStep(step + 1)}>{step + 1 === rounds.length ? "See result" : "Next question"}</button></div>}
      </div>}
  </section>;
}
