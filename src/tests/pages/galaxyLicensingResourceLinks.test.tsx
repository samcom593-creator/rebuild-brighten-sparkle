import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ auth: { user: { id: "u1" } as unknown, isLoading: false } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));

import ResourcesLicensing from "@/pages/ResourcesLicensing";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

function LoginProbe() {
  const location = useLocation();
  const from = (location.state as { from?: { pathname: string; search: string } } | null)?.from;
  return <p data-testid="login-from">{from ? `${from.pathname}${from.search}` : "none"}</p>;
}

function mount() {
  return render(
    <MemoryRouter initialEntries={["/resources/licensing"]}>
      <Routes>
        <Route path="/resources/licensing" element={<ResourcesLicensing />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.auth = { user: { id: "u1" }, isLoading: false };
});

describe("/resources/licensing", () => {
  it("opens each course separately for a signed-in agent, in the same tab", () => {
    mount();
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href")).toMatch(/^\/(?!\/)/);
      expect(link.getAttribute("target")).toBeNull();
    }
    const courses = screen.getAllByRole("link", { name: "Start Course" });
    expect(courses).toHaveLength(3);
    const destinations = courses.map(link => link.getAttribute("href"));
    expect(new Set(destinations).size).toBe(courses.length);
    expect(destinations.every(href => href?.startsWith(TRAINING_ROUTES.home + "/course/"))).toBe(true);
    expect(screen.getByRole("link", { name: /Galaxy Agent Playbook/ })).toHaveAttribute(
      "href", TRAINING_ROUTES.home + "?tab=library&q=Agent%20Playbook",
    );
    expect(screen.getByRole("link", { name: /Galaxy Dialer/ })).toHaveAttribute("href", "/dashboard/dialer");
  });

  it("sends a signed-in agent back to their dashboard, not the public landing", () => {
    mount();
    expect(screen.getByRole("link", { name: /Back to your dashboard/ })).toHaveAttribute("href", "/dashboard");
  });

  it("has one live recordings entry, no hand-copied list, no 'Updated weekly'", () => {
    mount();
    expect(screen.getAllByRole("link", { name: /Open recordings/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Open recordings/ })).toHaveAttribute("href", TRAINING_ROUTES.home + "?tab=recordings");
    expect(screen.queryByText(/Updated weekly/i)).toBeNull();
    expect(screen.queryByText("Vet Close 3")).toBeNull();
    const source = readFileSync("src/pages/ResourcesLicensing.tsx", "utf8");
    expect(source).not.toMatch(/const RECORDINGS\b|const PRESENTERS\b|target="_blank"/);
    expect(source).not.toMatch(/ready ?mode|agentlink|quoter/i);
  });

  it("tells a signed-out visitor to sign in and returns them to the item they picked", () => {
    mocks.auth = { user: null, isLoading: false };
    mount();
    expect(screen.getByText("These open inside your Galaxy account.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to home/ })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("link", { name: "Start Course" })).toBeNull();
    const starts = screen.getAllByRole("link", { name: /Sign in to start/ });
    expect(starts).toHaveLength(3);
    for (const link of starts) expect(link).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: /Galaxy training/ })).toHaveAttribute("href", "/training");
    fireEvent.click(screen.getByRole("link", { name: /Galaxy Agent Playbook/ }));
    expect(screen.getByTestId("login-from").textContent).toBe(TRAINING_ROUTES.home + "?tab=library&q=Agent%20Playbook");
  });
});
