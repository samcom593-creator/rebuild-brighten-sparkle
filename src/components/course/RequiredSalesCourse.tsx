import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { CourseTranscript } from "./CourseTranscript";
import { RequiredTrainingVideo } from "./RequiredTrainingVideo";
import { checkpointSalesLesson, readSalesCourse, submitSalesQuiz, type SalesCourse, type SalesLesson, type SalesProgress } from "@/lib/requiredSalesCourse";

function Quiz({ lesson, onSaved }: { lesson: SalesLesson; onSaved: (p: SalesProgress) => void }) {
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const attempt = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const retryAt = lesson.progress.retry_at ? Date.parse(lesson.progress.retry_at) : 0;
  const cooling = retryAt > now;
  useEffect(() => {
    if (!cooling) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, retryAt - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [cooling, retryAt]);
  async function submit() {
    if (pending.current || cooling || !lesson.questions.length || lesson.questions.some(q => answers[q.id] === undefined)) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      attempt.current ??= crypto.randomUUID();
      const result = await submitSalesQuiz(lesson.id, answers, attempt.current);
      attempt.current = null;
      if (!result.passed) setAnswers({});
      setNow(Date.now());
      onSaved(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The quiz submission couldn’t be confirmed. Retry the same answers.");
    } finally { pending.current = false; setBusy(false); }
  }
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3 className="text-lg font-semibold">Lesson quiz</h3>
    <p>Answer every question. A score of {lesson.pass_threshold}% passes this lesson.</p>
    {lesson.progress.score !== null && !lesson.progress.passed && <p role="status">Last score {lesson.progress.score}%. {cooling ? `Try again after ${new Date(retryAt).toLocaleString()}.` : "Review the lesson and try again."}</p>}
    {lesson.questions.map((q, i) => <fieldset key={q.id} disabled={busy || cooling || !!error} className="min-w-0 space-y-1 rounded-xl border p-3">
      <legend className="px-1 font-medium">{i + 1}. {q.question}</legend>
      {q.options.map((option, index) => <label key={option} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-muted">
        <input type="radio" required name={q.id} checked={answers[q.id] === index} onChange={() => setAnswers(a => ({ ...a, [q.id]: index }))} />{option}
      </label>)}
    </fieldset>)}
    {!lesson.questions.length && <p role="alert">The quiz questions are unavailable. Reload the course to try again.</p>}
    {error && <p role="alert">{error}</p>}
    <Button type="submit" className="min-h-11" disabled={busy || cooling || !lesson.questions.length || lesson.questions.some(q => answers[q.id] === undefined)}>
      {busy ? "Saving answers…" : error ? "Retry submission" : "Submit quiz"}
    </Button>
  </form>;
}

function Lesson({ lesson, onSaved }: { lesson: SalesLesson; onSaved: (p: SalesProgress) => void }) {
  const p = lesson.progress;
  const parts = lesson.video_parts.length ? lesson.video_parts : [{ title: lesson.title, url: lesson.video_url, duration_seconds: lesson.duration_seconds }];
  let offset = 0;
  let partIndex = 0;
  while (partIndex < parts.length - 1 && offset + parts[partIndex].duration_seconds <= p.position) {
    offset += parts[partIndex].duration_seconds;
    partIndex++;
  }
  const part = parts[partIndex];
  return <section aria-label={lesson.title} className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
    <header><p className="text-sm text-muted-foreground">Sales lesson {lesson.order_index + 1} of 6</p>
      <h2 className="text-2xl font-semibold">{lesson.title}</h2></header>
    {lesson.description && <p>{lesson.description}</p>}
    {lesson.learning_objectives?.length > 0 && <ul className="list-disc space-y-1 pl-5">{lesson.learning_objectives.map(objective => <li key={objective}>{objective}</li>)}</ul>}
    {!p.watched && <>
      <p className="text-sm text-muted-foreground">{parts.length > 1 ? `Part ${partIndex + 1} of ${parts.length} · ${part.title}. ` : ""}{p.position ? `Saved at ${Math.floor(p.position / 60)}:${String(p.position % 60).padStart(2, "0")}.` : "Progress saves as you watch."}</p>
      <RequiredTrainingVideo key={partIndex} media={{ src: part.url, title: part.title, poster: lesson.poster_url ?? undefined }}
        start={Math.max(0, p.position - offset)} autoPlay={partIndex > 0} checkpointSeconds={10}
        durationSeconds={partIndex === parts.length - 1 ? lesson.duration_seconds - offset : part.duration_seconds}
        onCheckpoint={async (seconds, ended) => {
          const end = partIndex === parts.length - 1 ? lesson.duration_seconds : offset + part.duration_seconds;
          const saved = await checkpointSalesLesson(lesson.id, ended ? end : Math.min(end - 1, offset + seconds));
          onSaved(saved);
          return saved.watched || saved.position >= end ? null : Math.max(0, saved.position - offset);
        }} />
    </>}
    <details className="rounded-lg border p-3"><summary className="cursor-pointer font-medium">Lesson notes and transcript</summary>
      <CourseTranscript module={lesson} /></details>
    {p.watched && !p.passed && <Quiz lesson={lesson} onSaved={onSaved} />}
    {p.passed && <div className="space-y-2"><p role="status">Quiz passed{p.score === null ? "." : ` with ${p.score}%.`}</p>
      <details><summary className="cursor-pointer py-2 font-medium">Review lesson videos</summary>{parts.map(segment =>
        <video key={segment.url} controls playsInline preload="none" aria-label={segment.title} className="mb-3 aspect-video w-full bg-black" src={segment.url} />)}</details></div>}
  </section>;
}

export function RequiredSalesCourse({ onComplete }: { onComplete?: () => void }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [gateLesson, setGateLesson] = useState<string | null>(null);
  const key = ["required-sales-course", user?.id];
  const course = useQuery({ queryKey: key, queryFn: readSalesCourse, enabled: !!user?.id, staleTime: 60_000, retry: 1 });
  const informed = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id || informed.current === user.id || !course.data?.complete || course.data.passed_count !== 6 ||
        course.data.modules.length !== 6 || course.data.modules.some(module => !module.progress.passed)) return;
    informed.current = user.id;
    const receipt = { userId: user.id, at: Date.now() };
    window.dispatchEvent(new CustomEvent("galaxy-training-finished", { detail: receipt }));
    onComplete?.();
    try { localStorage.setItem("galaxy-training-finished", JSON.stringify(receipt)); } catch { return; }
  }, [course.data, onComplete, user?.id]);
  if (!course.data) return <div className="space-y-2">{course.isError ? <><p role="alert">{course.error.message}</p>
    <Button onClick={() => void course.refetch()}>Retry loading lessons</Button></> : <p role="status">Loading your six sales lessons…</p>}</div>;
  const { modules, passed_count, complete } = course.data;
  const current = modules.find(m => !m.progress.passed);
  const requested = onComplete ? gateLesson : params.get("module");
  const lesson = modules.find(m => m.id === requested && (m.progress.passed || m.id === current?.id)) ?? current ?? modules[0];
  const openLesson = (id: string) => {
    if (onComplete) { setGateLesson(id); return; }
    const next = new URLSearchParams(params);
    next.set("module", id);
    setParams(next, { replace: true });
  };
  const save = (p: SalesProgress) => {
    client.setQueryData<SalesCourse>(key, old => {
      if (!old) return old;
      const next = old.modules.map(m => m.id === lesson.id ? { ...m, progress: p } : m);
      return { modules: next, passed_count: next.filter(m => m.progress.passed).length, complete: old.complete };
    });
    if (p.passed) {
      if (onComplete) setGateLesson(null);
      else if (params.has("module")) {
        const next = new URLSearchParams(params);
        next.delete("module");
        setParams(next, { replace: true });
      }
      void client.invalidateQueries({ queryKey: key, exact: true });
    }
  };
  return <div className="min-w-0 space-y-4">
    <p role="status" className="font-medium">{passed_count} of 6 sales lessons passed{complete ? ". Course complete." : "."}</p>
    {course.isRefetchError && <div role="alert">Galaxy couldn’t refresh your course status. <Button variant="outline" onClick={() => void course.refetch()}>Retry</Button></div>}
    <ol aria-label="Sales lessons" className="grid gap-2 sm:grid-cols-2">
      {modules.map((m,i) => <li key={m.id}><button type="button" disabled={m.id !== current?.id && !m.progress.passed}
        aria-current={m.id === lesson.id ? "step" : undefined} onClick={() => openLesson(m.id)}
        className="min-h-11 w-full rounded-lg border p-3 text-left text-sm aria-[current=step]:border-primary disabled:text-muted-foreground">
        <strong>{i + 1}. {m.title}</strong><br />{m.progress.passed ? "Passed" : m.id === current?.id ? m.progress.watched ? "Quiz ready" : "Continue lesson" : "Unlocks after the previous lesson"}
      </button></li>)}
    </ol>
    <Lesson key={lesson.id} lesson={lesson} onSaved={save} />
  </div>;
}
