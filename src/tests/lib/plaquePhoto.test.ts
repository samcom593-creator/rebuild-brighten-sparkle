import { describe, expect, it } from "vitest";
import { embedPlaquePhoto, plaquePhotoLink, withPlaquePhoto } from "@/lib/plaquePhoto";

const svg = (inner: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`)}`;
const SLOT = '<image id="plaque-photo-slot" x="80" y="700" width="920" height="900"/>';
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

describe("plaque photo", () => {
  it("reads the photo link the plaque carries, unescaping XML", () => {
    const url = svg(`<desc id="plaque-photo">https://x.supabase.co/a.png?v=1&amp;w=2</desc>${SLOT}`);
    expect(plaquePhotoLink(url)).toBe("https://x.supabase.co/a.png?v=1&w=2");
  });

  it("has no link without a slot, without a description, or for a non-https link", () => {
    expect(plaquePhotoLink(svg('<desc id="plaque-photo">https://x/a.png</desc>'))).toBeNull();
    expect(plaquePhotoLink(svg(SLOT))).toBeNull();
    expect(plaquePhotoLink(svg(`<desc id="plaque-photo">javascript:alert(1)</desc>${SLOT}`))).toBeNull();
    expect(plaquePhotoLink("https://cdn/plaque.png")).toBeNull();
    expect(plaquePhotoLink(null)).toBeNull();
  });

  it("puts the photo in the slot once, and then reports no link", () => {
    const url = svg(`<desc id="plaque-photo">https://x/a.png</desc>${SLOT}`);
    const filled = embedPlaquePhoto(url, PHOTO);
    const body = decodeURIComponent(filled.slice(filled.indexOf(",") + 1));
    expect(body).toContain(`<image id="plaque-photo-slot" href="${PHOTO}" x="80"`);
    expect(plaquePhotoLink(filled)).toBeNull();
    expect(embedPlaquePhoto(filled, PHOTO)).toBe(filled);
  });

  it("refuses anything but a base64 image for the slot", () => {
    const url = svg(`<desc id="plaque-photo">https://x/a.png</desc>${SLOT}`);
    expect(embedPlaquePhoto(url, 'x" onload="alert(1)')).toBe(url);
    expect(embedPlaquePhoto(url, "https://x/a.png")).toBe(url);
  });

  it("returns artwork without a photo link unchanged", async () => {
    expect(await withPlaquePhoto("https://cdn/plaque.png")).toBe("https://cdn/plaque.png");
    expect(await withPlaquePhoto(null)).toBeNull();
  });
});
