import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const application = { id: "app-1", first_name: "Dana", status: "new", license_progress: "licensed", license_status: "licensed", created_at: "2026-12-30T23:18:00Z" };
const state = vi.hoisted(() => ({ licensed: true }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1", email: "dana@example.com" }, workspacePending: true }) }));
vi.mock("@/lib/looseSupabase", () => ({
  looseSupabase: { rpc: async () => ({ data: [state.licensed ? application : { ...application, license_progress: "unlicensed", license_status: "unlicensed" }], error: null }) },
}));
vi.mock("@/components/landing/LicensingProofStep", () => ({ LicensingProofStep: () => <div>Licensing path</div> }));
vi.mock("@/components/dashboard/NextStepCard", () => ({ NextStepCard: () => null }));

import { ApplicantHome } from "@/components/onboarding/ApplicantHome";

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><ApplicantHome /></MemoryRouter>
  </QueryClientProvider>,
);

/** Paths this page is drawn on instead of the real page: everything behind ProtectedRoute. */
const app = readFileSync("src/App.tsx", "utf8");
const isProtected = (path: string) => app.split("\n").some((line) => line.includes(`path="${path}"`) && line.includes("<ProtectedRoute"));

describe("ApplicantHome before the team adds the person", () => {
  beforeEach(() => { state.licensed = true; });

  it("gives a licensed applicant a booking button with their details filled in", async () => {
    show();
    const href = (await screen.findByRole("link", { name: "Book my call" })).getAttribute("href")!;
    expect(href.startsWith("/booking/licensed-call?")).toBe(true);
    const query = new URLSearchParams(href.split("?")[1]);
    expect(query.get("name")).toBe("Dana");
    expect(query.get("email")).toBe("dana@example.com");
    expect(query.get("utm_content")).toBe("app-1");
  });

  it.each([true, false])("never links to a page that only draws this one again (licensed: %s)", async (licensed) => {
    state.licensed = licensed;
    show();
    await screen.findByRole("link", { name: "Open my status" });
    const paths = screen.getAllByRole("link").map((link) => link.getAttribute("href")!.split(/[?#]/)[0]).filter((path) => path.startsWith("/"));
    expect(isProtected("/dashboard/contracting-profile")).toBe(true);
    expect(paths.filter((path) => path.startsWith("/dashboard") || isProtected(path))).toEqual([]);
  });

  it("shows the what-to-tap film only to unlicensed applicants", async () => {
    show();
    await screen.findByRole("link", { name: "Book my call" });
    expect(screen.queryByText("Watch first: what to tap")).toBeNull();
  });
});
