import { describe, expect, it } from "vitest";
import { safeSvgDataUrl } from "@/lib/svgDataUrl";

const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

describe("safeSvgDataUrl (broken plaque artwork)", () => {
  it("escapes bare ampersands so the SVG parses", () => {
    const raw = `data:image/svg+xml;utf8,${svg('<image href="https://x.test/?name=A+B&background=000&amp;ok=1"/>')}`;
    const fixed = decodeURIComponent(safeSvgDataUrl(raw).split(",")[1]);
    expect(fixed).toContain("name=A+B&amp;background=000&amp;ok=1");
    expect(new DOMParser().parseFromString(fixed, "image/svg+xml").querySelector("parsererror")).toBeNull();
  });

  it("handles percent-encoded bodies and leaves other URLs alone", () => {
    const enc = `data:image/svg+xml;utf8,${encodeURIComponent(svg("<text>A &amp; B</text>"))}`;
    expect(decodeURIComponent(safeSvgDataUrl(enc).split(",")[1])).toContain("A &amp; B");
    expect(safeSvgDataUrl("https://cdn.test/a.png")).toBe("https://cdn.test/a.png");
    expect(safeSvgDataUrl(null)).toBeNull();
  });
});
