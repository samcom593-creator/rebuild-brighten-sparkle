/**
 * Top earners podium poster (Sam, 2026-12-08): "the top 3 earners podium ... put that inside of the awards,
 * and allow me to move that around as I please."
 *
 * Same 1080x1350 canvas, palette and type as the win cards, so it posts beside them. The numbers come from
 * galaxy_owner_money_leaders(), which answers nobody but an owner login: this file only ranks and draws.
 */
import { CARD_FONT, CARD_H, CARD_PALETTE, CARD_W, ensureFonts, fitWinPostText, loadCardImage } from "@/lib/winPostCard";
import { NO_NAME, usd, type MoneyRange } from "@/lib/moneyBoard";

export const EARNER_RANGES: ReadonlyArray<{ id: MoneyRange; label: string; noun: string }> = [
  { id: "today", label: "Today", noun: "today" },
  { id: "week", label: "Week", noun: "this week" },
  { id: "month", label: "Month", noun: "this month" },
  { id: "year", label: "Year", noun: "this year" },
];
export const rangeNoun = (range: MoneyRange) => EARNER_RANGES.find((r) => r.id === range)?.noun ?? "this month";

/** gross is the advance; full_gross the full first year of the same deals (Sam, 2026-12-09: the full year is public). */
export interface EarnerLike { id: string; name: string | null; is_owner: boolean; gross: number; full_gross?: number; deals: number }
/** amount: full first year, the printed headline. advance: the small line under it. */
export interface PodiumEarner { id: string; name: string; amount: number; advance?: number; deals: number }
export interface PodiumSpec { range: MoneyRange; start: string; end: string; earners: PodiumEarner[]; showAmounts: boolean }

/** The ranking the owner board shows: everyone but the owner who made money in the range, most first. */
export function pickPodium(earners: readonly EarnerLike[], count = 3): PodiumEarner[] {
  const full = (e: EarnerLike) => (typeof e.full_gross === "number" && Number.isFinite(e.full_gross) ? e.full_gross : e.gross);
  return earners
    .filter((e) => !e.is_owner && Number.isFinite(full(e)) && full(e) > 0)
    .sort((a, b) => full(b) - full(a) || (a.name ?? "").localeCompare(b.name ?? ""))
    .slice(0, Math.max(0, count))
    .map((e) => ({
      id: e.id,
      name: e.name?.trim() || NO_NAME,
      amount: full(e),
      ...(full(e) !== e.gross && Number.isFinite(e.gross) ? { advance: e.gross } : {}),
      deals: Number.isFinite(e.deals) ? Math.max(0, Math.round(e.deals)) : 0,
    }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 8, 2026", "Dec 1–8, 2026", "Jan 1 – Dec 8, 2026". */
export function podiumDates(start: string, end: string): string {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (start === end) return `${MONTHS[em - 1]} ${ed}, ${ey}`;
  if (sy === ey && sm === em) return `${MONTHS[sm - 1]} ${sd}–${ed}, ${ey}`;
  if (sy === ey) return `${MONTHS[sm - 1]} ${sd} – ${MONTHS[em - 1]} ${ed}, ${ey}`;
  return `${MONTHS[sm - 1]} ${sd}, ${sy} – ${MONTHS[em - 1]} ${ed}, ${ey}`;
}

export function podiumInitials(name: string): string {
  const parts = name.split(/\s+/).filter((part) => /\p{L}|\p{N}/u.test(part));
  if (parts.length === 0) return "GF";
  return [parts[0], parts.length > 1 ? parts[parts.length - 1] : null]
    .filter((part): part is string => Boolean(part))
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? "")
    .join("");
}

export const podiumFilename = (range: MoneyRange, end: string) => `galaxy-top-earners-${range}-${end}.png`;
const PLACE = ["1st", "2nd", "3rd"];
const dealsText = (deals: number) => `${deals} ${deals === 1 ? "deal" : "deals"}`;

/** What a screen reader hears, and what the page prints under the image. */
export function podiumAlt(spec: PodiumSpec): string {
  const lines = spec.earners.slice(0, 3).map((e, index) =>
    `${PLACE[index]}: ${e.name}${spec.showAmounts ? `, ${usd(e.amount)}${e.advance !== undefined ? ` (advance ${usd(e.advance)})` : ""}` : ""}`);
  return `Top earners ${rangeNoun(spec.range)}, ${podiumDates(spec.start, spec.end)}. ${lines.join(". ")}.`;
}

// ---------- where the owner keeps the card on the wall ----------

/** 0 = before every poster; `count` = after the last one. */
export function clampPosition(position: number, count: number): number {
  const whole = Number.isFinite(position) ? Math.trunc(position) : 0;
  return Math.min(Math.max(0, whole), Math.max(0, Math.trunc(count)));
}
export const movePosition = (position: number, delta: number, count: number) =>
  clampPosition(clampPosition(position, count) + delta, count);

export interface PosterPrefs { position: number; range: MoneyRange; showAmounts: boolean }
export const DEFAULT_POSTER_PREFS: PosterPrefs = { position: 0, range: "month", showAmounts: true };
const prefsKey = (userId: string) => `galaxy.awards.top-earners.v1.${userId}`;

/** Anything unreadable falls back to the default, one field at a time. */
export function parsePosterPrefs(raw: string | null): PosterPrefs {
  let saved: Record<string, unknown> = {};
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (value && typeof value === "object") saved = value as Record<string, unknown>;
  } catch {
    saved = {};
  }
  const position = typeof saved.position === "number" && Number.isFinite(saved.position) && saved.position >= 0
    ? Math.trunc(saved.position) : DEFAULT_POSTER_PREFS.position;
  const range = EARNER_RANGES.some((r) => r.id === saved.range) ? (saved.range as MoneyRange) : DEFAULT_POSTER_PREFS.range;
  const showAmounts = typeof saved.showAmounts === "boolean" ? saved.showAmounts : DEFAULT_POSTER_PREFS.showAmounts;
  return { position, range, showAmounts };
}

export function readPosterPrefs(userId: string): PosterPrefs {
  try {
    return parsePosterPrefs(window.localStorage.getItem(prefsKey(userId)));
  } catch {
    return DEFAULT_POSTER_PREFS;
  }
}

/** Saved on this device for this login. Where storage is blocked the choice lasts for the visit. */
export function writePosterPrefs(userId: string, prefs: PosterPrefs): boolean {
  try {
    window.localStorage.setItem(prefsKey(userId), JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

// ---------- drawing ----------

const { RED, GREEN, CYAN, GOLD, BG, PANEL, WHITE, MUTED, LINE } = CARD_PALETTE;
const SILVER = "#C9CED6";
const BRONZE = "#D08B5B";
const MARGIN = 66;
const COLUMN = 304;
const GAP = 18;
const FLOOR = 1160;
/** Left to right the wall reads 2nd, 1st, 3rd, with first place standing tallest. */
const SLOTS = [
  { x: MARGIN + COLUMN + GAP, height: 400, photo: 264, accent: GOLD, amount: 66 },
  { x: MARGIN, height: 320, photo: 212, accent: SILVER, amount: 54 },
  { x: MARGIN + 2 * (COLUMN + GAP), height: 270, photo: 212, accent: BRONZE, amount: 54 },
] as const;

type Ctx = CanvasRenderingContext2D;
function shape(ctx: Ctx, points: Array<[number, number]>) {
  ctx.beginPath();
  points.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/** Draws text shrunk and wrapped to its box. Returns the y where the text ends. */
function fitted(
  ctx: Ctx, text: string, x: number, y: number, width: number,
  o: { size: number; min?: number; lines?: number; weight?: number; italic?: boolean; align?: "left" | "center" | "right" },
): number {
  const font = (size: number) => `${o.italic ? "italic " : ""}${o.weight ?? 700} ${size}px ${CARD_FONT}`;
  // Heavy italics lean past their advance width; the measure keeps that lean inside the box.
  const fit = fitWinPostText(text, (value, size) => {
    ctx.font = font(size);
    const m = ctx.measureText(value);
    return Math.max(m.width, (m.actualBoundingBoxLeft ?? 0) + (m.actualBoundingBoxRight ?? m.width));
  }, { maxWidth: width, fontSize: o.size, minFontSize: o.min ?? o.size, maxLines: o.lines ?? 1 });
  const lineHeight = fit.fontSize * 1.08;
  ctx.font = font(fit.fontSize);
  ctx.textBaseline = "top";
  ctx.textAlign = o.align ?? "left";
  const anchor = o.align === "center" ? x + width / 2 : o.align === "right" ? x + width : x;
  fit.lines.forEach((line, index) => ctx.fillText(line, anchor, y + index * lineHeight));
  ctx.textAlign = "left";
  return y + fit.lines.length * lineHeight;
}

function portrait(ctx: Ctx, image: HTMLImageElement | null, who: string, x: number, y: number, size: number, accent: string) {
  const outline: Array<[number, number]> = [[x, y], [x + size, y], [x + size, y + size - 24], [x + size - 24, y + size], [x, y + size]];
  ctx.save();
  shape(ctx, outline);
  ctx.clip();
  ctx.fillStyle = PANEL;
  ctx.fillRect(x, y, size, size);
  if (image && image.naturalWidth >= 120 && image.naturalHeight >= 120) {
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    ctx.drawImage(image, x + (size - width) / 2, y + (size - height) * 0.25, width, height);
  } else {
    ctx.fillStyle = "#232730";
    shape(ctx, [[x + size * 0.52, y], [x + size * 0.76, y], [x + size * 0.34, y + size], [x + size * 0.1, y + size]]);
    ctx.fill();
    ctx.fillStyle = WHITE;
    fitted(ctx, podiumInitials(who), x + 18, y + size * 0.3, size - 36, { size: size * 0.38, min: 40, weight: 900, italic: true, align: "center" });
  }
  ctx.restore();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  shape(ctx, outline);
  ctx.stroke();
}

function step(ctx: Ctx, index: number, earner: PodiumEarner | undefined, image: HTMLImageElement | null, showAmounts: boolean) {
  const slot = SLOTS[index];
  const top = FLOOR - slot.height;
  const inner = COLUMN - 36;
  ctx.fillStyle = PANEL;
  shape(ctx, [[slot.x, top], [slot.x + COLUMN - 26, top], [slot.x + COLUMN, top + 26], [slot.x + COLUMN, FLOOR], [slot.x, FLOOR]]);
  ctx.fill();
  // The place number sits behind the words, low on the step.
  ctx.save();
  ctx.fillStyle = "#242833";
  ctx.font = `italic 900 210px ${CARD_FONT}`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "right";
  ctx.fillText(String(index + 1), slot.x + COLUMN - 22, FLOOR - 14);
  ctx.restore();
  ctx.fillStyle = earner ? slot.accent : LINE;
  ctx.fillRect(slot.x, top, 132, 8);
  if (!earner) {
    ctx.fillStyle = MUTED;
    fitted(ctx, "OPEN SPOT", slot.x + 18, top + 36, inner, { size: 26, weight: 800 });
    return;
  }
  portrait(ctx, image, earner.name, slot.x + (COLUMN - slot.photo) / 2, top - 24 - slot.photo, slot.photo, slot.accent);
  ctx.fillStyle = slot.accent;
  let y = fitted(ctx, PLACE[index].toUpperCase(), slot.x + 18, top + 30, inner, { size: 26, weight: 900 }) + 8;
  ctx.fillStyle = WHITE;
  y = fitted(ctx, earner.name.toUpperCase(), slot.x + 18, y, inner, { size: 36, min: 24, lines: 2, weight: 900, italic: true }) + 10;
  if (showAmounts) {
    ctx.fillStyle = GREEN;
    y = fitted(ctx, usd(earner.amount), slot.x + 18, y, inner, { size: slot.amount, min: 34, weight: 900, italic: true }) + 6;
    if (earner.advance !== undefined) {
      ctx.fillStyle = MUTED;
      y = fitted(ctx, `ADVANCE ${usd(earner.advance)}`, slot.x + 18, y, inner, { size: 22, weight: 700 }) + 4;
    }
  }
  if (earner.deals > 0) {
    ctx.fillStyle = MUTED;
    fitted(ctx, dealsText(earner.deals).toUpperCase(), slot.x + 18, y, inner, { size: 22, weight: 700 });
  }
}

function draw(ctx: Ctx, spec: PodiumSpec, images: ReadonlyArray<HTMLImageElement | null>) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  // The same cut-paper edges as the win cards, clear of names and numbers.
  ctx.fillStyle = "#2E1118";
  shape(ctx, [[890, 0], [1080, 0], [1080, 300], [1030, 300]]); ctx.fill();
  ctx.fillStyle = RED;
  shape(ctx, [[1006, 0], [1044, 0], [1080, 126], [1080, 250]]); ctx.fill();
  shape(ctx, [[0, 1190], [0, 1350], [92, 1350], [42, 1190]]); ctx.fill();

  shape(ctx, [[72, 65], [94, 65], [78, 112], [56, 112]]); ctx.fill();
  shape(ctx, [[102, 65], [124, 65], [108, 112], [86, 112]]); ctx.fill();
  ctx.fillStyle = WHITE;
  fitted(ctx, "GALAXY FINANCIAL", 140, 68, 650, { size: 36, weight: 900 });

  fitted(ctx, "TOP EARNERS", MARGIN, 152, 860, { size: 124, min: 90, weight: 900, italic: true });
  ctx.fillStyle = GOLD;
  fitted(ctx, rangeNoun(spec.range).toUpperCase(), MARGIN, 292, 600, { size: 58, min: 44, weight: 900, italic: true });
  ctx.fillStyle = CYAN;
  fitted(ctx, podiumDates(spec.start, spec.end).toUpperCase(), MARGIN, 366, 600, { size: 28, weight: 700 });

  SLOTS.forEach((_, index) => step(ctx, index, spec.earners[index], images[index] ?? null, spec.showAmounts));

  ctx.fillStyle = RED;
  ctx.fillRect(MARGIN + 6, 1210, 140, 5);
  ctx.fillStyle = WHITE;
  fitted(ctx, "GALAXYFINANCIAL.ORG", MARGIN, 1242, 500, { size: 29, weight: 900, italic: true });
  if (spec.showAmounts) {
    ctx.fillStyle = MUTED;
    fitted(ctx, "ESTIMATED COMMISSIONS + OVERRIDES", 560, 1248, CARD_W - MARGIN - 560, { size: 20, min: 16, weight: 700, align: "right" });
  }
}

/** The finished poster as a PNG. A photo that will not load is drawn as initials, never a broken box. */
export async function renderTopEarnersBlob(spec: PodiumSpec, photos: Readonly<Record<string, string>> = {}): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas rendering is unavailable");
  await ensureFonts();
  const images = await Promise.all(spec.earners.slice(0, SLOTS.length).map((e) => loadCardImage(photos[e.id])));
  draw(ctx, spec, images);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png");
  });
}
