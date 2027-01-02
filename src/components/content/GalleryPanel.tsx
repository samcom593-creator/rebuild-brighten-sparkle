// My gallery (Sam, 2026-12-26: "it's only for me"). The Launch Board's view of the footage on his MacBook: shoot days,
// newest first, each clip's length and resolution, where it opens in Dropbox, and whether a plan uses it yet.
// Names and dates only. No thumbnail or preview is made, because those would sit at a public address.
import { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TonePill } from "@/components/ui/delight/ToneBubble";
import { useGallery } from "@/hooks/useGallery";
import { cn } from "@/lib/utils";
import { countFolders, dayLabel, dropboxUrl, fileName, folderOf, lengthLabel, resolutionLabel, shootDays, type GalleryFolder } from "@/lib/gallery";

const FOLDERS: GalleryFolder[] = ["YouTube", "Reels", "Photos", "Audio"];
const DAYS_SHOWN = 14;
const CLIPS_SHOWN = 6;
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

export function GalleryPanel() {
  const { read, used, reload } = useGallery();
  const [folder, setFolder] = useState<"all" | GalleryFolder>("all");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [shown, setShown] = useState(DAYS_SHOWN);
  const [openDays, setOpenDays] = useState<ReadonlySet<string>>(new Set());
  const files = useMemo(() => read?.files ?? [], [read]);
  const totals = useMemo(() => countFolders(files), [files]);
  const days = useMemo(
    () => shootDays(files.filter((f) => (folder === "all" || folderOf(f) === folder) && (!unusedOnly || !used.has(f.sha256))), used),
    [files, folder, unusedOnly, used],
  );

  if (!read) return <Skeleton className="h-64 w-full" />;
  if (!read.ok) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 text-[15px]">
        <span>Your gallery did not load: {read.error}</span>
        <Button type="button" variant="outline" className="h-11" onClick={() => void reload()}>Try again</Button>
      </div>
    );
  }
  const chip = (on: boolean) => cn(
    "inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[15px] font-medium",
    on ? "border-primary bg-primary/15 text-foreground" : "border-border bg-card text-foreground",
  );

  return (
    <section aria-label="My gallery" className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-foreground">My gallery</h2>
        <p className="text-[15px] leading-6 text-muted-foreground">Only you can see this. It fills after each camera card and once a night.</p>
      </div>

      {files.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-[15px] text-muted-foreground">No footage is indexed yet. Put a camera card in the MacBook and its clips show up here.</p>
      ) : (
        <>
          <div role="group" aria-label="Filter the gallery" className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={folder === "all"} onClick={() => setFolder("all")} className={chip(folder === "all")}>All <span className="tabular-nums text-muted-foreground">{files.length.toLocaleString("en-US")}</span></button>
            {FOLDERS.filter((k) => k !== "Audio" || totals.Audio > 0).map((k) => (
              <button key={k} type="button" aria-pressed={folder === k} onClick={() => setFolder(k)} className={chip(folder === k)}>{k} <span className="tabular-nums text-muted-foreground">{totals[k].toLocaleString("en-US")}</span></button>
            ))}
            <button type="button" aria-pressed={unusedOnly} onClick={() => setUnusedOnly((v) => !v)} className={chip(unusedOnly)}>Not in a plan</button>
          </div>

          {days.length === 0 ? <p className="rounded-xl border border-dashed border-border p-6 text-[15px] text-muted-foreground">Nothing matches these filters.</p> : null}
          <ul className="space-y-4">
            {days.slice(0, shown).map((d) => (
              <li key={d.day ?? "none"} className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-3">
                  <h3 className="text-[16px] font-bold text-foreground">{dayLabel(d.day)}</h3>
                  <p className="text-[13px] text-muted-foreground">
                    {FOLDERS.filter((k) => d.counts[k] > 0).map((k) => `${k} ${d.counts[k]}`).join(" · ")}
                    {d.unused > 0 ? ` · ${plural(d.unused, "file")} not in a plan` : ""}
                  </p>
                </div>
                <ul className="divide-y divide-border">
                  {(openDays.has(d.day ?? "") ? d.files : d.files.slice(0, CLIPS_SHOWN)).map((f) => {
                    const plan = used.get(f.sha256);
                    const facts = [folderOf(f), lengthLabel(f.duration_s), resolutionLabel(f), f.camera].filter(Boolean).join(" · ");
                    return (
                      <li key={f.sha256} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="break-words text-[15px] font-semibold text-foreground">{fileName(f)}</p>
                          <p className="text-[13px] text-muted-foreground">{facts}</p>
                          {f.dropbox_path ? <p className="break-all text-[13px] text-muted-foreground">Dropbox/{f.dropbox_path}</p> : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {plan ? <TonePill tone="good">In a plan: {plan.title}</TonePill> : <TonePill tone="warm">Not in a plan</TonePill>}
                          {f.dropbox_ok && f.dropbox_path ? (
                            <Button asChild variant="outline" className="h-11">
                              <a href={dropboxUrl(f.dropbox_path)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${fileName(f)} in Dropbox`}><ExternalLink className="h-4 w-4" aria-hidden /> Open</a>
                            </Button>
                          ) : <span className="text-[13px] text-muted-foreground">Still copying to Dropbox</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {d.files.length > CLIPS_SHOWN && !openDays.has(d.day ?? "") ? (
                  <button type="button" onClick={() => setOpenDays((o) => new Set(o).add(d.day ?? ""))} aria-label={`Show all ${d.files.length} files from ${dayLabel(d.day)}`}
                    className="min-h-11 w-full border-t border-border px-4 text-left text-[15px] font-semibold text-foreground underline-offset-4 hover:underline">
                    Show all {d.files.length}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {days.length > shown ? <Button type="button" variant="outline" className="h-11 w-full" onClick={() => setShown((n) => n + DAYS_SHOWN)}>Show {plural(Math.min(DAYS_SHOWN, days.length - shown), "older day")}</Button> : null}
        </>
      )}
    </section>
  );
}
