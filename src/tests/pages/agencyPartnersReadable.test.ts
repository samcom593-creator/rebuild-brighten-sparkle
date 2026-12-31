import fs from "node:fs";
import { describe, expect, it } from "vitest";

// /agencies had white button text at 3.7:1 and a comparison table a screen reader could not read (2026-12-30).
const css = fs.readFileSync("src/pages/agency-partners.css", "utf8");
const page = fs.readFileSync("src/pages/AgencyPartners.tsx", "utf8");

function whiteOn(name: string) {
  const m = css.match(new RegExp(`--${name}: hsl\\((\\d+) (\\d+)% (\\d+)%\\)`));
  if (!m) throw new Error(`--${name} is not an hsl() color`);
  const [h, s, l] = [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 1.05 / (0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4) + 0.05);
}

describe("/agencies is readable", () => {
  it("puts white text only on the red that passes 4.5:1", () => {
    expect(whiteOn("ap-red")).toBeLessThan(4.5);
    expect(whiteOn("ap-red-fill")).toBeGreaterThanOrEqual(4.5);
    expect(css).not.toMatch(/background: var\(--ap-red\)/);
  });

  it("gives every comparison row a header and cells", () => {
    const rows = page.split("\n").filter((line) => line.includes('role="row"'));
    expect(rows).toHaveLength(5);
    expect(rows[0].match(/role="columnheader"/g)).toHaveLength(3);
    for (const row of rows.slice(1)) {
      expect(row.match(/role="rowheader"/g)).toHaveLength(1);
      expect(row.match(/role="cell"/g)).toHaveLength(2);
    }
  });
});
