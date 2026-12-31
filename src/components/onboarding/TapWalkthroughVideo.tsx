import { useState } from "react";

type TapFilm = { title: string; durationLabel: string; src: string; poster: string; captions: string };

/** Portrait screen recording that shows a new agent exactly what to tap. Shown first on the pages a new hire lands on. */
export function TapWalkthroughVideo({ film, className = "" }: { film: TapFilm; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <section aria-label={`Watch first: ${film.title}`} className={`rounded-2xl border border-primary/40 bg-card p-4 text-foreground ${className}`}>
      <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-primary">Watch first: what to tap</p>
      <h2 className="mt-1 text-lg font-bold leading-tight">{film.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{film.durationLabel} · the Galaxy screens you will see, every tap circled.</p>
      <video controls playsInline preload="metadata" poster={film.poster} aria-label={film.title}
        onError={() => setFailed(true)}
        className="mx-auto mt-3 block aspect-[390/844] w-full max-w-[280px] rounded-xl border border-primary/30 bg-black object-contain">
        <source src={film.src} type="video/mp4" onError={() => setFailed(true)} />
        <track kind="captions" src={film.captions} srcLang="en" label="English" />
      </video>
      {failed && <p className="mt-2 text-sm text-muted-foreground">Video unavailable. <a className="underline" href={film.src}>Open the recording</a>.</p>}
    </section>
  );
}
