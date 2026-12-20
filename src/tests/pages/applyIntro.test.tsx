import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  invoke: vi.fn<(fn: string) => Promise<{ data: unknown; error: unknown }>>(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn().mockResolvedValue({ data: null, error: null }), functions: { invoke: api.invoke } },
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import Apply from "@/pages/Apply";

const TITLE = "Sell life insurance with Galaxy Financial";
const open = (query = "") => render(<MemoryRouter initialEntries={[`/apply${query}`]}><Apply /></MemoryRouter>);
const resolver = (result: unknown) =>
  api.invoke.mockImplementation(async (fn) =>
    fn === "resolve-ref-slug" ? { data: result, error: null } : { data: { managers: [] }, error: null },
  );

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  resolver(null);
});

describe("/apply says what it is before asking for details", () => {
  it("states the job, how it pays and how long it takes", () => {
    open();
    expect(screen.getByRole("heading", { name: TITLE })).toBeTruthy();
    expect(screen.getByText(/1099 contractor, paid on commission only/)).toBeTruthy();
    expect(screen.getByText("Takes about 3 minutes.")).toBeTruthy();
    expect(screen.queryByText(/invited you to apply/)).toBeNull();
  });

  it("names the recruiter whose link was used", async () => {
    resolver({ resolved: true, agent_id: "00000000-0000-4000-8000-000000000001", display_name: "Test Recruiter" });
    open("?ref=test-recruiter-000001");
    expect(await screen.findByText("Test Recruiter invited you to apply")).toBeTruthy();
  });

  it("names nobody when the link does not resolve", async () => {
    open("?ref=no-such-recruiter-000001");
    await waitFor(() => expect(screen.getAllByRole("status").length).toBeGreaterThan(0));
    expect(screen.queryByText(/invited you to apply/)).toBeNull();
    expect(document.querySelector(".application-intro-invite")).toBeNull();
  });

  it("makes no income claim", () => {
    open();
    expect(document.querySelector(".application-intro")?.textContent).not.toMatch(/[$%]|income|earn/i);
  });

  it("is gone once the applicant is past the first step", async () => {
    sessionStorage.setItem("apex_apply_form", JSON.stringify({ firstName: "A", lastName: "B" }));
    sessionStorage.setItem("apex_apply_step", "2");
    open();
    await screen.findByText("Your Experience");
    expect(screen.queryByRole("heading", { name: TITLE })).toBeNull();
  });
});
