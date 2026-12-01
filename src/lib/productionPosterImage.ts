import { drawProductionHeadline } from "../../shared/drawProductionHeadline.mjs";

export interface HeadlineBox { x: number; y: number; width: number; height: number }

export function isHeadlineBox(value: unknown): value is HeadlineBox {
  if (!value || typeof value !== "object") return false;
  const b = value as HeadlineBox;
  return [b.x, b.y, b.width, b.height].every(Number.isInteger) && b.x >= 0 && b.y >= 0 &&
    b.width > 0 && b.height > 0 && b.x + b.width <= 1080 && b.y + b.height <= 1350;
}

const wholeDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dollarsAndCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const posterDollars = (value: number) => (Number.isInteger(value) ? wholeDollars : dollarsAndCents).format(value);

export function parsePosterAmount(text: string): number | null {
  const dollars = text.trim();
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(dollars)) return null;
  const value = Number(dollars.replace(/[$,]/g, ""));
  return Number.isFinite(value) && value < 1e12 ? value : null;
}

type PosterEdits = {
  headline?: { box: HeadlineBox; text: string };
  amount?: { box: HeadlineBox; value: number };
};

async function decode(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

function drawAmount(ctx: CanvasRenderingContext2D, artwork: HTMLImageElement, box: HeadlineBox, value: number) {
  const { x, y, width, height } = box;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  // Restore the underlying engraving before replacing the original printed numerals.
  ctx.drawImage(artwork, 0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.translate(x + width / 2, y + height / 2);
  ctx.transform(1, 0, -0.14, 1, 0, 0);
  const label = posterDollars(value);
  ctx.font = '900 ' + Math.round(height * 0.95) + 'px "Hanken Grotesk", sans-serif';
  const metrics = ctx.measureText(label);
  const scale = Math.min(1, (width * 0.86) / metrics.width);
  ctx.scale(scale, scale);
  ctx.textAlign = "center";
  const baseline = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  const ink = ctx.createLinearGradient(0, baseline - metrics.actualBoundingBoxAscent, 0, baseline + metrics.actualBoundingBoxDescent);
  ink.addColorStop(0, "#fffbea");
  ink.addColorStop(0.39, "#bdaa90");
  ink.addColorStop(0.48, "#fff9df");
  ink.addColorStop(1, "#c2a58c");
  ctx.fillStyle = ink;
  ctx.shadowColor = "#22060a";
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 5;
  ctx.fillText(label, 0, baseline);
  ctx.restore();
}

export async function withPosterEdits(source: Blob, edits: PosterEdits): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const [img, artwork] = await Promise.all([
      decode(url), edits.amount ? decode("/img/galaxy-award-engraving.webp") : undefined,
      document.fonts.load('800 48px "Hanken Grotesk"'), document.fonts.load('900 160px "Hanken Grotesk"'),
    ]);
    if (img.naturalWidth !== 1080 || img.naturalHeight !== 1350) throw new Error("Unexpected poster dimensions");
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The poster could not be opened");
    ctx.drawImage(img, 0, 0);
    if (edits.amount && artwork) drawAmount(ctx, artwork, edits.amount.box, edits.amount.value);
    if (edits.headline) drawProductionHeadline(canvas, { ...edits.headline.box, text: edits.headline.text });
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG export failed")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
