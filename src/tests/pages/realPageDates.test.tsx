/** Legal pages must not claim they changed on whatever day someone happens to look. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Privacy from "@/pages/Privacy";
import Terms from "@/pages/Terms";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("last-updated date on legal pages", () => {
  it.each([["Privacy", Privacy], ["Terms", Terms]])("%s shows the same date on any day", (_name, Page) => {
    for (const day of ["2027-01-01T18:00:00Z", "2027-06-15T18:00:00Z"]) {
      vi.setSystemTime(new Date(day));
      const { container } = render(<MemoryRouter><Page /></MemoryRouter>);
      expect(container.textContent).toContain("Last updated: November 11, 2026");
      cleanup();
    }
  });
});
