import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LicensingProgressCard } from "@/components/dashboard/LicensingProgressCard";

// Two reads of public.applications: people still climbing (license_status <> licensed) and people
// licensed in the last 30 days (license_status = licensed). The stub answers by which filter ran.
let ladder: { data: unknown[] | null; error: unknown } = { data: [], error: null };
let licensed: { data: unknown[] | null; error: unknown } = { data: [], error: null };
const filters: Array<[string, string, unknown]> = [];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      let isLicensedRead = false;
      const builder: Record<string, unknown> = {};
      const chain = (name: string) => (column: string, value: unknown) => {
        filters.push([name, column, value]);
        if (name === "eq" && column === "license_status" && value === "licensed") isLicensedRead = true;
        return builder;
      };
      for (const name of ["select", "is", "neq", "eq", "in", "gte", "order"]) builder[name] = chain(name);
      builder.limit = () => {
        if (table !== "applications") return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
        return Promise.resolve(isLicensedRead ? licensed : ladder);
      };
      return builder;
    },
  },
}));

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><LicensingProgressCard /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  filters.length = 0;
  ladder = {
    data: [
      { id: "1", first_name: "Ana", last_name: "Reyes", license_progress: "passed_test" },
      { id: "2", first_name: "Ben", last_name: "Cole", license_progress: "finished_course" },
      { id: "3", first_name: "Cy", last_name: "Dunn", license_progress: "finished_course" },
      { id: "4", first_name: "Di", last_name: "Eads", license_progress: "course_purchased" },
    ],
    error: null,
  };
  licensed = { data: [{ id: "9", first_name: "Eve", last_name: "Frost", licensed_at: "2026-12-01T00:00:00Z" }], error: null };
});

describe("LicensingProgressCard", () => {
  it("shows a count per step and links each one to the Pre-Licensing page on that step", async () => {
    renderCard();
    const passed = await screen.findByRole("link", { name: "Passed the exam: 1" });
    expect(passed.getAttribute("href")).toBe("/dashboard/prelicensing?stage=passed_test");
    expect(screen.getByRole("link", { name: "Finished the course: 2" }).getAttribute("href")).toBe("/dashboard/prelicensing?stage=finished_course");
    expect(screen.getByRole("link", { name: "In the course: 1" }).getAttribute("href")).toBe("/dashboard/prelicensing?stage=course_purchased");
    expect(screen.getByRole("link", { name: "Exam booked: 0" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Licensed, last 30 days: 1" }).getAttribute("href")).toBe("/dashboard/prelicensing?stage=licensed_recent");
    // Nobody has fingerprints done, so that step stays off the card.
    expect(screen.queryByRole("link", { name: /Fingerprints done/ })).toBeNull();
  });

  it("names the people who passed the exam and who just got licensed", async () => {
    renderCard();
    await screen.findByRole("link", { name: "Passed the exam: 1" });
    expect(screen.getByText(/Ana R\./)).toBeTruthy();
    expect(screen.getByText(/Eve F\./)).toBeTruthy();
    expect(screen.getByText(/Ben C\., Cy D\./)).toBeTruthy();
  });

  it("reads the same people as the Pre-Licensing page: not terminated, split on licensed", async () => {
    renderCard();
    await screen.findByRole("link", { name: "Passed the exam: 1" });
    expect(filters.filter(([name, column]) => name === "is" && column === "terminated_at")).toHaveLength(2);
    expect(filters).toContainEqual(["neq", "license_status", "licensed"]);
    expect(filters).toContainEqual(["eq", "license_status", "licensed"]);
  });

  it("says the numbers did not load instead of showing zeros", async () => {
    ladder = { data: null, error: { message: "permission denied for table applications" } };
    renderCard();
    await waitFor(() => expect(screen.getByRole("button", { name: /try again|retry/i })).toBeTruthy());
    expect(screen.queryByRole("link", { name: /Passed the exam/ })).toBeNull();
  });
});
