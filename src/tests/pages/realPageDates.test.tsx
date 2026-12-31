/** Public pages must not claim they changed, or a job was posted, on whatever day someone happens to look. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import Privacy from "@/pages/Privacy";
import Terms from "@/pages/Terms";
import StateCareerLanding from "@/pages/StateCareerLanding";

const DAYS = ["2027-01-01T18:00:00Z", "2027-06-15T18:00:00Z"];
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => { cleanup(); vi.useRealTimers(); });

const jobOn = (day: string) => {
  vi.setSystemTime(new Date(day));
  render(
    <MemoryRouter initialEntries={["/careers/texas"]}><Routes><Route path="/careers/:state" element={<StateCareerLanding />} /></Routes></MemoryRouter>,
  );
  const job = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((s) => JSON.parse(s.textContent ?? "{}")).find((j) => j["@type"] === "JobPosting");
  cleanup();
  return job;
};

describe("dates on public pages", () => {
  it.each([["Privacy", Privacy], ["Terms", Terms]])("%s shows the same last-updated date on any day", (_name, Page) => {
    for (const day of DAYS) {
      vi.setSystemTime(new Date(day));
      const { container } = render(<MemoryRouter><Page /></MemoryRouter>);
      expect(container.textContent).toContain("Last updated: November 11, 2026");
      cleanup();
    }
  });

  it("keeps the job's posting date and moves only its closing date", () => {
    const [first, later] = DAYS.map(jobOn);
    expect([first.datePosted, later.datePosted]).toEqual(["2026-05-29", "2026-05-29"]);
    expect([first.validThrough, later.validThrough]).toEqual(["2027-03-02", "2027-08-14"]);
  });
});
