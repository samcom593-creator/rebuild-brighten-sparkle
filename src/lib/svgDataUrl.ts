/**
 * Plaque artwork stored as `data:image/svg+xml` URLs. Older plaques embed an avatar link with bare `&`
 * (ui-avatars `?name=A+B&background=...`), which is not well-formed XML, so the browser drew nothing and
 * Award history showed alt text (found 2026-12-08: 28 of 32 plaques broken on one page). This escapes bare
 * ampersands and re-encodes the SVG; every other URL is returned unchanged.
 */
const BARE_AMP = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/gi;

export function safeSvgDataUrl<T extends string | null | undefined>(url: T): T {
  if (!url || !/^data:image\/svg\+xml/i.test(url)) return url;
  const comma = url.indexOf(",");
  if (comma < 0) return url;
  const head = url.slice(0, comma);
  if (/;base64$/i.test(head)) return url;
  let body: string;
  try { body = decodeURIComponent(url.slice(comma + 1)); } catch { body = url.slice(comma + 1); } // empty-catch-allow:already-decoded-svg
  const fixed = body.replace(BARE_AMP, "&amp;");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fixed)}` as T;
}
