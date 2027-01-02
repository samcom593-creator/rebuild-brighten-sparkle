/**
 * Sam's footage gallery on the Launch Board: the types and the pure rules.
 *
 * The rows are the index of ~/Gallery on the MacBook (table sam_gallery_files, owner only). Nothing here calls a model:
 * proposals come from what was shot, on which day, in which shape and for how long. The index does not know what a clip
 * is about, so a proposal never claims to.
 */
import type { DbClient } from "@/lib/contentProjects";

export interface GalleryFile {
  sha256: string; path: string; kind: string; bytes: number | null; width: number | null; height: number | null;
  duration_s: number | null; camera: string | null; shot_at: string | null; shoot_day: string | null;
  dropbox_path: string | null; dropbox_ok: boolean;
}
/** The part of a plan card the gallery reads. */
export interface GalleryPlan { id: string; title: string; clip?: string | null; brief?: Record<string, unknown> | null }
export type GalleryFolder = "YouTube" | "Reels" | "Photos" | "Audio";
export interface ShootDay { day: string | null; files: GalleryFile[]; counts: Record<GalleryFolder, number>; unused: number }

export const GALLERY_COLUMNS = "sha256, path, kind, bytes, width, height, duration_s, camera, shot_at, shoot_day, dropbox_path, dropbox_ok";

export const fileName = (f: Pick<GalleryFile, "path">): string => f.path.split("/").pop() ?? f.path;
/** card-intake files sound recordings under YouTube too, so the kind decides before the folder does. */
export function folderOf(f: Pick<GalleryFile, "path" | "kind">): GalleryFolder {
  if (f.kind === "photo") return "Photos";
  if (f.kind === "audio") return "Audio";
  return f.path.startsWith("Reels/") ? "Reels" : "YouTube";
}
const noCounts = (): Record<GalleryFolder, number> => ({ YouTube: 0, Reels: 0, Photos: 0, Audio: 0 });
export function countFolders(files: readonly GalleryFile[]): Record<GalleryFolder, number> {
  const out = noCounts();
  for (const f of files) out[folderOf(f)] += 1;
  return out;
}

export function lengthLabel(seconds: number | null | undefined): string | null {
  if (seconds == null || !(Number(seconds) > 0)) return null;
  const s = Math.max(1, Math.round(Number(seconds)));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}
export const resolutionLabel = (f: Pick<GalleryFile, "width" | "height">): string | null => (f.width && f.height ? `${f.width} × ${f.height}` : null);
/** "Sat, Dec 26, 2026" for a YYYY-MM-DD day. Noon UTC, so no time zone can move it to the day before. */
export function dayLabel(day: string | null): string {
  if (!day) return "No date on the file";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
/** The signed-in Dropbox page for a file. It opens only for someone logged in to Sam's Dropbox. */
export function dropboxUrl(path: string): string {
  const parts = path.split("/"); const name = parts.pop() ?? "";
  return `https://www.dropbox.com/home/${parts.map(encodeURIComponent).join("/")}?preview=${encodeURIComponent(name)}`;
}

const planClips = (c: GalleryPlan): string[] => {
  const v = c.brief?.gallery_clips;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};
/** Which plan uses each clip: file hash -> the plan. A plan names clips by hash, or by Dropbox path in `clip`. */
export function plansByClip(files: readonly GalleryFile[], plans: readonly GalleryPlan[]): Map<string, GalleryPlan> {
  const byPath = new Map(files.flatMap((f) => [f.path, f.dropbox_path].filter((p): p is string => !!p).map((p) => [p, f.sha256] as const)));
  const out = new Map<string, GalleryPlan>();
  for (const plan of plans) {
    const fromPath = plan.clip ? byPath.get(plan.clip.trim()) : undefined;
    for (const sha of [...planClips(plan), ...(fromPath ? [fromPath] : [])]) if (!out.has(sha)) out.set(sha, plan);
  }
  return out;
}

const byShot = (a: GalleryFile, b: GalleryFile) => (a.shot_at ?? "").localeCompare(b.shot_at ?? "") || a.path.localeCompare(b.path);
/** Shoot days, newest first, each day's files in the order they were shot. Files with no date come last. */
export function shootDays(files: readonly GalleryFile[], used: ReadonlyMap<string, unknown>): ShootDay[] {
  const days = new Map<string, GalleryFile[]>();
  for (const f of files) { const k = f.shoot_day ?? ""; const list = days.get(k); if (list) list.push(f); else days.set(k, [f]); }
  return [...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([k, list]) => ({
    day: k || null, files: [...list].sort(byShot), counts: countFolders(list), unused: list.filter((f) => !used.has(f.sha256)).length,
  }));
}

export interface FootagePiece { key: string; format: "long" | "short"; day: string; title: string; clips: GalleryFile[]; seconds: number }
/** Under a minute of horizontal footage is b-roll, not a long-form. Under 5 seconds of vertical is a misfire. */
const LONG_MIN_SECONDS = 60;
const SHORT_MIN_SECONDS = 5;
const SHORTS_PER_DAY = 3;
const secs = (f: GalleryFile) => Number(f.duration_s ?? 0);

/**
 * Pieces the footage can already make, newest shoot day first: one long-form from a day's unused horizontal clips, and
 * a Short from each of its longest unused vertical clips. Every proposal names its real files.
 */
export function proposePieces(files: readonly GalleryFile[], used: ReadonlyMap<string, unknown>, limit = 6): FootagePiece[] {
  const out: FootagePiece[] = [];
  for (const d of shootDays(files, used)) {
    if (!d.day) continue;
    const free = d.files.filter((f) => f.kind === "video" && !used.has(f.sha256));
    const wide = free.filter((f) => folderOf(f) === "YouTube" && secs(f) > 0);
    const total = wide.reduce((n, f) => n + secs(f), 0);
    if (total >= LONG_MIN_SECONDS) out.push({ key: `gallery:long:${wide[0].sha256.slice(0, 16)}`, format: "long", day: d.day, title: `Long-form from ${dayLabel(d.day)}`, clips: wide, seconds: total });
    const tall = free.filter((f) => folderOf(f) === "Reels" && secs(f) >= SHORT_MIN_SECONDS).sort((a, b) => secs(b) - secs(a) || byShot(a, b)).slice(0, SHORTS_PER_DAY).sort(byShot);
    for (const f of tall) out.push({ key: `gallery:short:${f.sha256.slice(0, 16)}`, format: "short", day: d.day, title: `Short from ${dayLabel(d.day)}, ${fileName(f)}`, clips: [f], seconds: secs(f) });
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** The footage a plan names, for its row: "Sat, Dec 26, 2026: 2026-12-26 10.11.12.mp4 and 3 more". */
export function footageLine(plan: GalleryPlan, byHash: ReadonlyMap<string, GalleryFile>): string | null {
  const clips = planClips(plan).map((s) => byHash.get(s)).filter((f): f is GalleryFile => !!f);
  if (!clips.length) return null;
  return `${dayLabel(clips[0].shoot_day)}: ${fileName(clips[0])}${clips.length > 1 ? ` and ${clips.length - 1} more` : ""}`;
}

const message = (e: unknown): string => (e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "read failed").slice(0, 200);
export interface GalleryRead { ok: boolean; files: GalleryFile[]; plans: GalleryPlan[]; error: string | null }

/** Every row, a page at a time: the API returns at most 1,000 rows a request, and a silent cut would hide shoot days. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const PAGE = 1000; const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
export async function loadGallery(db: DbClient): Promise<GalleryRead> {
  try {
    const [files, plans] = await Promise.all([
      readAll<GalleryFile>((a, z) => db.from("sam_gallery_files").select(GALLERY_COLUMNS).order("shot_at", { ascending: false, nullsFirst: false }).order("sha256", { ascending: true }).range(a, z)),
      readAll<GalleryPlan>((a, z) => db.from("content_cards").select("id, title, clip, brief").is("archived_at", null).order("id", { ascending: true }).range(a, z)),
    ]);
    return { ok: true, files, plans, error: null };
  } catch (e) { return { ok: false, files: [], plans: [], error: message(e) }; }
}

/** What a plan saves when it takes a piece's footage. It lands in editing, because the filming is done. */
export function footageChanges(piece: FootagePiece, brief: Record<string, unknown> | null | undefined): { status: "edit"; clip: string; brief: Record<string, unknown> } {
  const first = piece.clips[0];
  return { status: "edit", clip: first.dropbox_path ?? first.path, brief: { ...(brief ?? {}), gallery_clips: piece.clips.map((f) => f.sha256), shoot_day: piece.day } };
}
