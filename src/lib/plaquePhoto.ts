import { useEffect, useState } from "react";
import { safeSvgDataUrl } from "@/lib/svgDataUrl";

/**
 * Agent photos on plaque artwork. Browsers never load an outside image inside an SVG shown through
 * <img>; they drew a broken-image icon across the photo frame on every plaque (found 2026-12-09).
 * build_plaque_svg now draws red initials in the frame, leaves an empty
 * <image id="plaque-photo-slot"> on top, and carries the photo link in <desc id="plaque-photo">.
 * This fetches that photo, shrinks it, and embeds it as a data URL, which browsers do draw.
 * If the photo cannot load, the plaque keeps its initials.
 */
const PHOTO_DESC = /<desc id="plaque-photo">([^<]*)<\/desc>/;
const PHOTO_SLOT = /<image id="plaque-photo-slot"(?![^>]*\bhref=)/;
const MAX_SIDE = 720;

function decodeSvg(url: string): string | null {
  if (!/^data:image\/svg\+xml/i.test(url)) return null;
  const comma = url.indexOf(",");
  if (comma < 0 || /;base64$/i.test(url.slice(0, comma))) return null;
  try { return decodeURIComponent(url.slice(comma + 1)); } catch { return null; } // empty-catch-allow:not-an-encoded-svg
}

const unescapeXml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The https photo link a plaque carries, or null when it has none or already shows its photo. */
export function plaquePhotoLink(url: string | null | undefined): string | null {
  const svg = url ? decodeSvg(safeSvgDataUrl(url)) : null;
  if (!svg || !PHOTO_SLOT.test(svg)) return null;
  const link = PHOTO_DESC.exec(svg)?.[1];
  const href = link ? unescapeXml(link.trim()) : "";
  return /^https:\/\//i.test(href) ? href : null;
}

/** The plaque with an image data URL put in its photo slot. Anything else is returned unchanged. */
export function embedPlaquePhoto(url: string, photoDataUrl: string): string {
  const svg = decodeSvg(safeSvgDataUrl(url));
  if (!svg || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photoDataUrl)) return url;
  const filled = svg.replace(PHOTO_SLOT, `<image id="plaque-photo-slot" href="${photoDataUrl}"`);
  return filled === svg ? url : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(filled)}`;
}

const photos = new Map<string, Promise<string | null>>();

function loadPhoto(link: string): Promise<string | null> {
  let pending = photos.get(link);
  if (!pending) {
    pending = new Promise((resolve) => {
      if (typeof Image === "undefined" || typeof document === "undefined") return resolve(null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        try {
          const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(null);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.86));
        } catch {
          resolve(null); // empty-catch-allow:cross-origin-photo-keeps-initials
        }
      };
      img.onerror = () => resolve(null);
      img.src = link;
    });
    photos.set(link, pending);
  }
  return pending;
}

/** The plaque artwork with the agent's photo in it, for <img>, downloads and shares. */
export async function withPlaquePhoto<T extends string | null | undefined>(url: T): Promise<T> {
  const safe = safeSvgDataUrl(url);
  const link = plaquePhotoLink(safe);
  if (!safe || !link) return safe;
  const photo = await loadPhoto(link);
  return (photo ? embedPlaquePhoto(safe, photo) : safe) as T;
}

/** safeSvgDataUrl right away, then the same artwork with the photo once it has loaded. */
export function usePlaqueArt<T extends string | null | undefined>(url: T): T {
  const [art, setArt] = useState<T>(() => safeSvgDataUrl(url));
  useEffect(() => {
    let live = true;
    setArt(safeSvgDataUrl(url));
    if (plaquePhotoLink(url)) void withPlaquePhoto(url).then((next) => { if (live) setArt(next); });
    return () => { live = false; };
  }, [url]);
  return art;
}
