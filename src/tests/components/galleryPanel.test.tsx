import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, writes: [] as Array<{ op: string; payload: Row }>, fail: false }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    let op = "select"; let payload: Row = {}; let id: unknown = null; let single = false;
    const run = () => {
      if (db.fail && table === "sam_gallery_files") return { data: null, error: { message: "permission denied" } };
      const rows = (db.tables[table] ??= []);
      if (op === "insert") { const row = { id: "new-1", scheduled_for: null, due_date: null, hook: "", ...payload }; rows.push(row); db.writes.push({ op, payload }); return { data: row, error: null }; }
      if (op === "update") { const row = rows.find((r) => r.id === id); if (row) Object.assign(row, payload); db.writes.push({ op, payload }); return { data: row ? { ...row } : null, error: null }; }
      return { data: single ? rows[0] ?? null : [...rows], error: null };
    };
    const q: Record<string, unknown> = {};
    for (const k of ["select", "order", "is", "limit"]) q[k] = () => q;
    Object.assign(q, {
      eq: (_: string, v: unknown) => { id = v; return q; }, insert: (p: Row) => { op = "insert"; payload = p; return q; }, update: (p: Row) => { op = "update"; payload = p; return q; },
      single: () => { single = true; return q; }, maybeSingle: () => { single = true; return q; }, range: () => Promise.resolve(run()),
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
    });
    return q;
  };
  return { supabase: { from } };
});

import { GalleryPanel } from "@/components/content/GalleryPanel";
import { LaunchPlanner } from "@/components/content/LaunchPlanner";

const clip = (sha: string, path: string, day: string, o: Row = {}): Row => ({
  sha256: sha, path, kind: "video", bytes: 1, width: 3840, height: 2160, duration_s: 751, camera: "DJI", shot_at: `${day}T10:00:00`, shoot_day: day, dropbox_path: path, dropbox_ok: true, ...o,
});
const card = (o: Row): Row => ({ title: "Card", hook: "", caption: "", clip: "", status: "idea", due_date: null, brand: "YT", content_type: "long", scheduled_for: null, published_url: null, brief: {}, sort: 1, created_at: "2026-12-01", ...o });

beforeEach(() => {
  db.fail = false; db.writes = [];
  db.tables = {
    sam_gallery_files: [
      clip("w1", "YouTube/2026/wide.mp4", "2026-12-26"),
      clip("r1", "Reels/2026/tall.mp4", "2026-12-25", { width: 2160, height: 3840, duration_s: 21, dropbox_ok: false }),
      clip("p1", "Photos/2026/still.jpg", "2026-12-25", { kind: "photo", duration_s: null }),
    ],
    content_cards: [card({ id: "c1", title: "Morning run", status: "edit", clip: "Reels/2026/tall.mp4" }), card({ id: "c2", title: "Day in the life", brief: { pillar: "faith" } })],
  };
});

describe("My gallery", () => {
  it("shows shoot days newest first with counts, length, resolution, path and whether a plan uses each clip", async () => {
    render(<GalleryPanel />);
    await screen.findByText("wide.mp4");
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Sat, Dec 26, 2026", "Fri, Dec 25, 2026"]);
    expect(screen.getByRole("button", { name: "YouTube 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Photos 1" })).toBeInTheDocument();
    const wide = screen.getByText("wide.mp4").closest("li") as HTMLElement;
    expect(within(wide).getByText("YouTube · 12:31 · 3840 × 2160 · DJI")).toBeInTheDocument();
    expect(within(wide).getByText("Dropbox/YouTube/2026/wide.mp4")).toBeInTheDocument();
    expect(within(wide).getByText("Not in a plan")).toBeInTheDocument();
    expect(within(wide).getByRole("link", { name: "Open wide.mp4 in Dropbox" })).toHaveAttribute("href", "https://www.dropbox.com/home/YouTube/2026?preview=wide.mp4");
    const tall = screen.getByText("tall.mp4").closest("li") as HTMLElement;
    expect(within(tall).getByText("In a plan: Morning run")).toBeInTheDocument();
    expect(within(tall).queryByRole("link")).toBeNull();
    expect(within(tall).getByText("Still copying to Dropbox")).toBeInTheDocument();
  });
  it("shows six files of a long day until all are asked for", async () => {
    db.tables.sam_gallery_files = Array.from({ length: 9 }, (_, i) => clip(`x${i}`, `Reels/2026/c${i}.mp4`, "2026-12-26"));
    render(<GalleryPanel />);
    await screen.findByText("c0.mp4");
    expect(screen.queryByText("c8.mp4")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show all 9 files/ }));
    expect(screen.getByText("c8.mp4")).toBeInTheDocument();
  });
  it("filters to the clips no plan uses", async () => {
    render(<GalleryPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Not in a plan" }));
    expect(screen.queryByText("tall.mp4")).toBeNull();
    expect(screen.getByText("wide.mp4")).toBeInTheDocument();
  });
  it("says a failed read failed, and an empty index is empty", async () => {
    db.fail = true;
    const { unmount } = render(<GalleryPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("permission denied");
    unmount(); db.fail = false; db.tables.sam_gallery_files = [];
    render(<GalleryPanel />);
    expect(await screen.findByText(/No footage is indexed yet/)).toBeInTheDocument();
  });
});

describe("the planner reads the gallery", () => {
  it("proposes only unused clips, and a new plan keeps their names and shoot day", async () => {
    render(<LaunchPlanner />);
    const box = await screen.findByRole("region", { name: "Ready from your footage" });
    expect(within(box).getByText("Long-form · Sat, Dec 26, 2026")).toBeInTheDocument();
    expect(within(box).queryByText(/tall\.mp4/)).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: /Use this footage/ }));
    await waitFor(() => expect(db.writes).toHaveLength(1));
    expect(db.writes[0]).toMatchObject({ op: "insert", payload: { status: "edit", content_type: "long", clip: "YouTube/2026/wide.mp4", brief: { gallery_clips: ["w1"], shoot_day: "2026-12-26" } } });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Ready from your footage" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Recorded/ }));
    expect(screen.getByText("Footage: Sat, Dec 26, 2026: wide.mp4")).toBeInTheDocument();
  });
  it("puts footage on an idea that is already there without losing its brief", async () => {
    render(<LaunchPlanner />);
    const box = await screen.findByRole("region", { name: "Ready from your footage" });
    fireEvent.change(within(box).getByRole("combobox"), { target: { value: "c2" } });
    fireEvent.click(within(box).getByRole("button", { name: /Use this footage/ }));
    await waitFor(() => expect(db.writes).toHaveLength(1));
    expect(db.writes[0]).toMatchObject({ op: "update", payload: { status: "edit", brief: { pillar: "faith", gallery_clips: ["w1"] } } });
  });
  it("still plans when the gallery cannot be read", async () => {
    db.fail = true;
    render(<LaunchPlanner />);
    expect(await screen.findByText(/no footage is suggested/)).toBeInTheDocument();
    expect(screen.getByText("Day in the life")).toBeInTheDocument();
  });
});
