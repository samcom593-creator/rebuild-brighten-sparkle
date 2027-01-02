import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  dayLabel, dropboxUrl, footageChanges, footageLine, lengthLabel, loadGallery, plansByClip, proposePieces, shootDays, type GalleryFile,
} from "@/lib/gallery";
import type { DbClient } from "@/lib/contentProjects";

let n = 0;
export function file(p: string, o: Partial<GalleryFile> = {}): GalleryFile {
  n += 1;
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2})\.(\d{2})\.(\d{2})/.exec(p);
  return {
    sha256: n.toString(16).padStart(64, "0"), path: p, kind: "video", bytes: 1, width: 3840, height: 2160, duration_s: 40, camera: "DJI",
    shot_at: m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}` : null, shoot_day: m ? m[1] : null, dropbox_path: p, dropbox_ok: true, ...o,
  };
}
const none = new Map<string, unknown>();

describe("shoot days", () => {
  it("are newest first, clips in shot order, with counts and undated files last", () => {
    const days = shootDays([
      file("YouTube/2026/2026-12-25 09.00.00.mp4"), file("odd.mp4"), file("Reels/2026/2026-12-26 12.00.00.mp4"),
      file("Photos/2026/2026-12-26 08.00.00.jpg", { kind: "photo", duration_s: null }), file("YouTube/2026/2026-12-26 10.00.00.mp4"),
    ], none);
    expect(days.map((d) => d.day)).toEqual(["2026-12-26", "2026-12-25", null]);
    expect(days[0].files.map((f) => f.path.split("/")[0])).toEqual(["Photos", "YouTube", "Reels"]);
    expect(days[0].counts).toEqual({ YouTube: 1, Reels: 1, Photos: 1, Audio: 0 });
  });
  it("read the day as written, whatever the time zone", () => {
    expect(dayLabel("2026-12-26")).toBe("Sat, Dec 26, 2026");
    expect(dayLabel(null)).toBe("No date on the file");
  });
  it("write lengths as a clock and an unknown length as nothing", () => {
    expect([lengthLabel(9.4), lengthLabel(751), lengthLabel(3725), lengthLabel(null), lengthLabel(0)]).toEqual(["0:09", "12:31", "1:02:05", null, null]);
  });
  it("link to the signed-in Dropbox page, never a share link", () => {
    expect(dropboxUrl("Reels/2026/2026-12-26 12.00.00.mp4")).toBe("https://www.dropbox.com/home/Reels/2026?preview=2026-12-26%2012.00.00.mp4");
  });
});

describe("which clips a plan uses", () => {
  const a = file("YouTube/2026/2026-12-26 10.00.00.mp4"), b = file("Reels/2026/2026-12-26 11.00.00.mp4"), c = file("Reels/2026/2026-12-26 12.00.00.mp4");
  it("counts a clip named by hash or attached by path, and leaves the rest free", () => {
    const used = plansByClip([a, b, c], [{ id: "1", title: "By hash", brief: { gallery_clips: [a.sha256] } }, { id: "2", title: "By path", clip: b.path, brief: null }]);
    expect(used.get(a.sha256)?.title).toBe("By hash");
    expect(used.get(b.sha256)?.title).toBe("By path");
    expect(used.has(c.sha256)).toBe(false);
  });
});

describe("pieces proposed from the footage", () => {
  const w1 = file("YouTube/2026/2026-12-26 10.00.00.mp4", { duration_s: 45 }), w2 = file("YouTube/2026/2026-12-26 10.05.00.mp4", { duration_s: 30 });
  const tall = [6, 50, 20, 30].map((s, i) => file(`Reels/2026/2026-12-26 11.0${i}.00.mp4`, { duration_s: s }));
  const misfire = file("Reels/2026/2026-12-26 12.00.00.mp4", { duration_s: 2 });
  const old = file("Reels/2026/2026-12-20 12.00.00.mp4", { duration_s: 15 });
  it("name real clips by shoot day: one long-form, the day's three longest vertical clips, then older days", () => {
    const pieces = proposePieces([old, misfire, ...tall, w2, w1], none);
    expect(pieces.map((p) => [p.format, p.day, p.clips.length])).toEqual([
      ["long", "2026-12-26", 2], ["short", "2026-12-26", 1], ["short", "2026-12-26", 1], ["short", "2026-12-26", 1], ["short", "2026-12-20", 1],
    ]);
    expect(pieces[0].clips).toEqual([w1, w2]);
    expect(pieces.flatMap((p) => p.clips)).not.toContain(misfire);
    expect(pieces.flatMap((p) => p.clips)).not.toContain(tall[0]);
  });
  it("never offer a clip a plan already uses, a photo, or a long-form from under a minute", () => {
    expect(proposePieces([w1, w2], new Map([[w1.sha256, 1]]))).toEqual([]);
    expect(proposePieces([file("Photos/2026/2026-12-26 08.00.00.jpg", { kind: "photo" })], none)).toEqual([]);
  });
  it("save the clip, the hashes and the shoot day, keep the idea's own brief, and read back on the plan's row", () => {
    const piece = proposePieces([w1, w2], none)[0];
    const saved = footageChanges(piece, { pillar: "faith" });
    expect(saved).toEqual({ status: "edit", clip: w1.path, brief: { pillar: "faith", gallery_clips: [w1.sha256, w2.sha256], shoot_day: "2026-12-26" } });
    const plan = { id: "1", title: "x", ...saved };
    expect(footageLine(plan, new Map([w1, w2].map((f) => [f.sha256, f])))).toBe("Sat, Dec 26, 2026: 2026-12-26 10.00.00.mp4 and 1 more");
    expect(proposePieces([w1, w2], plansByClip([w1, w2], [plan]))).toEqual([]);
  });
});

describe("reading the index", () => {
  const client = (rows: Record<string, unknown[]>, fail?: string) => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "order", "is"]) q[k] = () => q;
      q.range = async (a: number, z: number) => (t === fail ? { data: null, error: { message: "no access" } } : { data: (rows[t] ?? []).slice(a, z + 1), error: null });
      return q;
    },
  }) as unknown as DbClient;
  it("pages past the API's 1,000-row limit", async () => {
    const r = await loadGallery(client({ sam_gallery_files: Array.from({ length: 2300 }, (_, i) => ({ sha256: String(i) })) }));
    expect(r.files).toHaveLength(2300);
  });
  it("reports a failed read instead of an empty gallery", async () => {
    expect(await loadGallery(client({}, "sam_gallery_files"))).toMatchObject({ ok: false, error: "no access" });
  });
});

describe("owner only", () => {
  it("sits behind the owner route on the Launch Board, with no page of its own", () => {
    const app = readFileSync(path.resolve(__dirname, "../../App.tsx"), "utf8");
    expect(app).toMatch(/path="\/dashboard\/launch-board" element=\{<ProtectedRoute requireAdmin><SamOnlyRoute>/);
    expect(app).not.toMatch(/GalleryPanel/);
  });
});
