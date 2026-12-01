import { drawProductionHeadline } from "../../shared/drawProductionHeadline.mjs";

export interface HeadlineBox { x: number; y: number; width: number; height: number }

export function isHeadlineBox(value: unknown): value is HeadlineBox {
  if (!value || typeof value !== "object") return false;
  const b = value as HeadlineBox;
  return [b.x, b.y, b.width, b.height].every(Number.isInteger) && b.x >= 0 && b.y >= 0 &&
    b.width > 0 && b.height > 0 && b.x + b.width <= 1080 && b.y + b.height <= 1350;
}

export async function withPosterHeadline(source: Blob, box: HeadlineBox, title: string): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.src = url;
    await Promise.all([img.decode(), document.fonts.load('800 48px "Hanken Grotesk"')]);
    if (img.naturalWidth !== 1080 || img.naturalHeight !== 1350) throw new Error("Unexpected poster dimensions");
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The poster could not be opened");
    ctx.drawImage(img, 0, 0);
    drawProductionHeadline(canvas, { ...box, text: title });
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG export failed")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
