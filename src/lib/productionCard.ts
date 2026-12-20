/**
 * Production board poster (Sam, 2026-12-08): the agent Home's "Your production" board as a 1080x1350 PNG,
 * ready for Instagram. Same canvas size, fonts and share sheet as the win cards (src/lib/winPostCard.ts),
 * in Galaxy black: red brand, green money (Sam 12-08). The agent's own numbers only, saved by the agent.
 */
import { CARD_FONT, CARD_H, CARD_PALETTE, CARD_W, ensureFonts } from "@/lib/winPostCard";

export interface ProductionCardSpec {
  name: string;
  /** e.g. "December". */
  month: string;
  premium: number;
  /** Month over month change in percent, or null when there is no prior month to compare. */
  trendPct: number | null;
  dealsMonth: number;
  premiumWeek: number;
  best: { label: string; amount: number } | null;
  /** Up to 30 daily amounts, oldest first, and their 7-day running average. */
  days: number[];
  average: number[];
}

const { GREEN, WHITE, MUTED, RED } = CARD_PALETTE;
/** Galaxy red: the brand (Sam 12-08, "red brand, green money"). */
const BRAND = "#F2334A";
const BG = "#07070A";
const M = 72;
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const short = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K` : money(n));

export const productionCardFilename = (name: string, month: string) =>
  `galaxy-production-${(/[a-z]/i.test(name) ? name : "mine").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${month.toLowerCase()}.png`;

type Ctx = CanvasRenderingContext2D;

/** The largest size, from `size` down, at which one line fits `maxWidth`; leaves ctx.font set to it. */
function fit(ctx: Ctx, value: string, maxWidth: number, size: number, weight: number, italic: boolean) {
  let s = size;
  do {
    ctx.font = `${italic ? "italic " : ""}${weight} ${s}px ${CARD_FONT}`;
    if (ctx.measureText(value).width <= maxWidth) break;
    s -= 2;
  } while (s > 12);
  return s;
}

/** One line, shrunk until it fits. */
function text(ctx: Ctx, value: string, x: number, y: number, maxWidth: number, size: number, weight = 800, italic = false, align: CanvasTextAlign = "left") {
  const s = fit(ctx, value, maxWidth, size, weight, italic);
  ctx.textAlign = align;
  ctx.textBaseline = "top";
  ctx.fillText(value, x, y);
  ctx.textAlign = "left";
  return s;
}

function background(ctx: Ctx) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = ctx.createRadialGradient(CARD_W, 0, 0, CARD_W, 0, 900);
  glow.addColorStop(0, "rgba(242, 51, 74, 0.34)");
  glow.addColorStop(1, "rgba(242, 51, 74, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const green = ctx.createRadialGradient(0, CARD_H, 0, 0, CARD_H, 800);
  green.addColorStop(0, "rgba(30, 215, 120, 0.16)");
  green.addColorStop(1, "rgba(30, 215, 120, 0)");
  ctx.fillStyle = green;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  // the board's grid, fading out down the card (a faded stroke, so the red glow underneath stays whole)
  const grid = ctx.createLinearGradient(0, 0, 0, 520);
  grid.addColorStop(0, "rgba(255,255,255,0.06)");
  grid.addColorStop(1, "rgba(255,255,255,0)");
  ctx.strokeStyle = grid;
  ctx.lineWidth = 1;
  for (let x = 0; x <= CARD_W; x += 54) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, 520); ctx.stroke(); }
  for (let y = 0; y <= 520; y += 54) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(CARD_W, y + 0.5); ctx.stroke(); }
  // red frame
  ctx.strokeStyle = "rgba(242, 51, 74, 0.6)";
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, CARD_W - 48, CARD_H - 48);
}

function chart(ctx: Ctx, days: number[], average: number[], top: number, height: number) {
  const n = Math.max(days.length, 1);
  const width = CARD_W - M * 2;
  const step = width / n;
  const max = Math.max(1, ...days, ...average) * 1.08;
  const y = (v: number) => top + height - (v / max) * height;
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach((f) => { ctx.beginPath(); ctx.moveTo(M, y(max * f)); ctx.lineTo(M + width, y(max * f)); ctx.stroke(); });
  const bar = ctx.createLinearGradient(0, top, 0, top + height);
  bar.addColorStop(0, "#5BFF9E");
  bar.addColorStop(1, "#0FA855");
  days.forEach((v, i) => {
    if (v <= 0) return;
    ctx.fillStyle = bar;
    ctx.fillRect(M + i * step + step * 0.16, y(v), step * 0.68, top + height - y(v));
  });
  ctx.strokeStyle = "rgba(255,255,255,0.3)";
  ctx.beginPath(); ctx.moveTo(M, top + height + 0.5); ctx.lineTo(M + width, top + height + 0.5); ctx.stroke();
  if (average.length > 1) {
    ctx.save();
    ctx.shadowColor = GREEN;
    ctx.shadowBlur = 22;
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.beginPath();
    average.forEach((v, i) => (i ? ctx.lineTo(M + i * step + step / 2, y(v)) : ctx.moveTo(M + step / 2, y(v))));
    ctx.stroke();
    const lx = M + (average.length - 1) * step + step / 2;
    ctx.fillStyle = GREEN;
    ctx.beginPath(); ctx.arc(lx, y(average[average.length - 1]), 11, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}

function draw(ctx: Ctx, spec: ProductionCardSpec) {
  background(ctx);
  ctx.fillStyle = BRAND;
  text(ctx, "GALAXY FINANCIAL", M, 70, 600, 34, 900);
  // An unresolved name ("—") never goes on a poster: the line reads "MY PRODUCTION" instead.
  const named = /[a-z]/i.test(spec.name);
  ctx.fillStyle = WHITE;
  text(ctx, named ? spec.name.toUpperCase() : "MY PRODUCTION", M, 150, CARD_W - M * 2, 78, 900, true);
  ctx.fillStyle = MUTED;
  text(ctx, `${spec.month.toUpperCase()} PRODUCTION · ANNUAL PREMIUM`, M, 244, CARD_W - M * 2, 30, 800);

  // the number, money green
  const numberTop = 300;
  const size = fit(ctx, money(spec.premium), CARD_W - M * 2, 220, 900, true);
  const figure = ctx.createLinearGradient(0, numberTop, 0, numberTop + size);
  figure.addColorStop(0, "#FFFFFF");
  figure.addColorStop(0.45, "#7BFFB0");
  figure.addColorStop(1, "#12B35C");
  ctx.save();
  ctx.shadowColor = "rgba(40, 230, 120, 0.5)";
  ctx.shadowBlur = 40;
  ctx.fillStyle = figure;
  text(ctx, money(spec.premium), M - 6, numberTop, CARD_W - M * 2, 220, 900, true);
  ctx.restore();

  let y = numberTop + size + 26;
  // Shared publicly: the trend line appears only when production is up (Sam 2026-12-18).
  if (spec.trendPct !== null && Number.isFinite(spec.trendPct) && spec.trendPct >= 0.05) {
    const up = spec.trendPct >= 0;
    const label = `${up ? "▲ +" : "−"}${Math.abs(spec.trendPct).toFixed(1)}% · 7 FULL DAYS VS PRIOR 7`;
    ctx.font = `900 30px ${CARD_FONT}`;
    const w = ctx.measureText(label).width + 44;
    ctx.fillStyle = up ? "rgba(123, 245, 168, 0.14)" : "rgba(241, 57, 69, 0.16)";
    ctx.strokeStyle = up ? GREEN : RED;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(M, y, w, 56, 28);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = up ? GREEN : RED;
    text(ctx, label, M + 22, y + 12, w, 30, 900);
    y += 56;
  }

  chart(ctx, spec.days, spec.average, Math.max(y + 60, 760), 290);
  ctx.fillStyle = MUTED;
  text(ctx, "LAST 30 DAYS", M, 1096, 400, 22, 800);
  ctx.fillStyle = GREEN;
  text(ctx, "— 7-DAY AVERAGE", CARD_W - M, 1096, 400, 22, 800, false, "right");

  // three stats
  const stats: Array<[string, string, string]> = [
    [`DEALS · ${spec.month.toUpperCase()}`, spec.dealsMonth.toLocaleString("en-US"), GREEN],
    ["THIS WEEK", short(spec.premiumWeek), GREEN],
    [spec.best ? `BEST DAY · ${spec.best.label.toUpperCase()}` : "BEST DAY", spec.best ? short(spec.best.amount) : "—", WHITE],
  ];
  const col = (CARD_W - M * 2) / 3;
  stats.forEach(([label, value, color], i) => {
    const x = M + i * col;
    ctx.fillStyle = MUTED;
    text(ctx, label, x, 1150, col - 20, 22, 800);
    ctx.fillStyle = color;
    text(ctx, value, x, 1182, col - 20, 62, 900, true);
  });

  ctx.fillStyle = BRAND;
  ctx.fillRect(M, 1274, 120, 5);
  ctx.fillStyle = WHITE;
  text(ctx, "GALAXYFINANCIAL.ORG", CARD_W - M, 1262, 500, 26, 900, true, "right");
}

export async function renderProductionCardBlob(spec: ProductionCardSpec): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas rendering is unavailable");
  await ensureFonts();
  draw(ctx, spec);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png");
  });
}
