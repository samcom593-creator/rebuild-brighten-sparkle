import { readFileSync } from "node:fs";
import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WhatShippedTodayBanner } from "@/components/dashboard/WhatShippedTodayBanner";
import type { ShippedItem } from "@/data/shipped-data";
import { insertShippedFiles } from "../../shared/shipped-order.mjs";
import { parseArchive, readShippedFiles } from "../../scripts/lib/shipped.mjs";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }) => children,
  motion: { div: "div", li: "li" },
}));

// Reconstruct the old single literal independently of the Vite glob. The
// migrated Nov 25 row originally sat directly above the human-dated history.
function singleList(): ShippedItem[] {
  const path = "src/data/shipped-data.ts";
  const rows: ShippedItem[] = parseArchive(readFileSync(path, "utf8")).map(row => ({
    ts: row.ts.text, label: row.label.text, commit: row.commit?.text, detail: row.detail?.text,
  }));
  for (const { item } of readShippedFiles(path).sort((a, b) => a.item.commit < b.item.commit ? 1 : -1)) {
    const index = rows.findIndex(row => !/^\d{4}-/.test(row.ts) || row.ts <= item.ts);
    rows.splice(index < 0 ? rows.length : index, 0, item);
  }
  return rows;
}

async function renderReceipts(count: number) {
  const panel = render(<WhatShippedTodayBanner />);
  const heading = panel.getByText(`${count} platform changes live`);
  expect(panel.container.querySelector("li")).toBeNull();
  fireEvent.click(heading);
  const showAll = await panel.findByText(`Show all ${count} receipts`, {}, { timeout: 7000 }); // ~850 files load here
  const list = () => Array.from(panel.container.querySelectorAll("li"), li => [
    li.textContent, li.querySelector("a")?.getAttribute("href"),
  ]);
  const first = list();
  expect(first).toHaveLength(15);
  fireEvent.click(showAll);
  const all = list();
  expect(all).toHaveLength(count);
  panel.unmount();
  return { first, all };
}

it("renders identical wording, order, links and totals before and after splitting the log", async () => {
  const rows = singleList();
  vi.doMock("@/data/shipped-data", () => ({ SHIPPED: rows }));
  const before = await renderReceipts(rows.length);
  vi.doUnmock("@/data/shipped-data");
  const after = await renderReceipts(rows.length);
  expect(after).toEqual(before);
  expect((await import("@/data/shipped-data")).SHIPPED).toEqual(rows);
}, 15000);

it("interleaves queued rows with new files and keeps same-day files in slug order", () => {
  const archive = [{ ts: "2026-12-29" }, { ts: "today" }, { ts: "yesterday" }];
  insertShippedFiles(archive, [
    { ts: "2026-12-28", commit: "older" },
    { ts: "2026-12-30", commit: "second" },
    { ts: "2026-12-30", commit: "first" },
  ]);
  expect(archive).toEqual([
    { ts: "2026-12-30", commit: "first" }, { ts: "2026-12-30", commit: "second" },
    { ts: "2026-12-29" }, { ts: "2026-12-28", commit: "older" },
    { ts: "today" }, { ts: "yesterday" },
  ]);
});
