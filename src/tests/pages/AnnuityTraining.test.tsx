/**
 * Annuity Training (/dashboard/training/annuities).
 *
 * Pinned (Sam, 2026-12-18): agents never see comp, commission or chargeback rates, no worked
 * commission example, no "chargebacks are HARSH" framing, and no text that points at a route
 * that does not exist. Leaders (admin / manager) keep one number-free comp note.
 *
 * Mark-as-Read saves on the account through save_hub_course_progress and reads back from
 * hub_course_progress; localStorage is used only when nobody is signed in. No "0 of N".
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authState, previewState, db, toastError } = vi.hoisted(() => ({
  authState: { user: { id: "user-1" } as { id: string } | null, isAdmin: false, isManager: false },
  previewState: { isPreviewing: false, previewRole: null as string | null },
  db: {
    rows: [] as Array<{ item_id: string; kind: string }>,
    readError: null as { message: string } | null,
    filters: [] as Array<[string, unknown]>,
    table: "",
    rpc: vi.fn(),
  },
  toastError: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => authState }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => previewState }));
vi.mock("@/components/training/TrainingWorkspaceNav", () => ({ TrainingWorkspaceNav: () => null }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => {
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      db.filters.push([column, value]);
      return chain;
    },
    limit: async () => ({ data: db.readError ? null : db.rows, error: db.readError }),
  };
  return {
    supabase: {
      from: (table: string) => {
        db.table = table;
        return chain;
      },
      rpc: db.rpc,
    },
  };
});

import AnnuityTraining from "@/pages/AnnuityTraining";

const SOURCE = readFileSync(resolve(__dirname, "../../pages/AnnuityTraining.tsx"), "utf8");
const STORAGE_KEY = "apex-annuity-training-completed";

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><AnnuityTraining /></MemoryRouter>
    </QueryClientProvider>,
  );
}

function openModule4() {
  fireEvent.click(screen.getByRole("button", { name: /Module 4/ }));
}

beforeEach(() => {
  authState.user = { id: "user-1" };
  authState.isAdmin = false;
  authState.isManager = false;
  previewState.isPreviewing = false;
  previewState.previewRole = null;
  db.rows = [];
  db.readError = null;
  db.filters = [];
  db.table = "";
  db.rpc.mockReset();
  db.rpc.mockImplementation(async (_name: string, args: { p_item_id: string; p_kind: string }) => ({
    data: { item_id: args.p_item_id, kind: args.p_kind, score: null, passed: null, completed_at: "2026-12-19T00:00:00Z", attempts: 0 },
    error: null,
  }));
  toastError.mockReset();
  window.localStorage.clear();
});

describe("Annuity Training copy", () => {
  it("source carries no comp rates, worked commission math, loss framing, or dead route", () => {
    expect(SOURCE).not.toMatch(/\d+\s*-\s*\d+%\s*commission/i);
    expect(SOURCE).not.toMatch(/at \d+% commission/i);
    expect(SOURCE).not.toMatch(/you earn \$/i);
    expect(SOURCE).not.toMatch(/chargebacks are HARSH/i);
    expect(SOURCE).not.toMatch(/chargeback window/i);
    expect(SOURCE).not.toMatch(/0% renewal/i);
    expect(SOURCE).not.toMatch(/claw back your commission/i);
    expect(SOURCE).not.toContain("/dashboard/commission-grids");
    expect(SOURCE).not.toMatch(/AgentLink|ReadyMode|Quoter/);
    // Objection scripts: NAIC guaranty-association model acts bar using the association as a reason
    // to buy, and no invented upside figure or unverified carrier-rating promise.
    expect(SOURCE).not.toMatch(/Guaranty Association/i);
    expect(SOURCE).not.toMatch(/\d+\s*-\s*\d+% of the upside/i);
    expect(SOURCE).not.toMatch(/only contract with A-rated/i);
    expect(SOURCE).not.toContain("—");
  });

  it("an agent reads Module 4 with no percentages, dollar math, or leader note", async () => {
    renderPage();
    await screen.findByText("Start");
    openModule4();
    expect(screen.getByRole("heading", { name: "Module 4 · Business That Stays" })).toBeInTheDocument();
    const body = document.body.textContent ?? "";
    expect(body).not.toMatch(/\d\s*%/);
    expect(body).not.toMatch(/\$\d/);
    expect(body).not.toMatch(/commission-grids/);
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
  });

  it("an admin or manager sees the number-free comp note on Module 4 only", () => {
    authState.isManager = true;
    renderPage();
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
    openModule4();
    expect(screen.getByText("Leader note: comp")).toBeInTheDocument();
    const note = screen.getByText("Leader note: comp").parentElement?.textContent ?? "";
    expect(note).not.toMatch(/\d/);
  });

  it("Sam previewing as an agent sees the agent page", () => {
    authState.isAdmin = true;
    previewState.isPreviewing = true;
    previewState.previewRole = "agent";
    renderPage();
    openModule4();
    expect(screen.queryByText("Leader note: comp")).not.toBeInTheDocument();
  });
});

describe("Annuity Training progress", () => {
  it("reads this agent's saved modules from hub_course_progress, scoped to the user and course", async () => {
    db.rows = [{ item_id: "intro", kind: "lesson" }, { item_id: "retired-module", kind: "lesson" }];
    renderPage();
    expect(await screen.findByText("1 of 6 read")).toBeInTheDocument();
    expect(db.table).toBe("hub_course_progress");
    expect(db.filters).toEqual(expect.arrayContaining([["user_id", "user-1"], ["course_id", "annuities"]]));
    expect(screen.getByRole("status")).toHaveTextContent("Read");
    expect(screen.queryByRole("button", { name: "Mark as Read" })).not.toBeInTheDocument();
  });

  it("never shows 0 of N before anything is read", async () => {
    renderPage();
    await screen.findByText("Start");
    const body = document.body.textContent ?? "";
    expect(body).not.toMatch(/\b0\s*(\/|of)\s*6\b/);
    expect(body).not.toMatch(/complete\b/i);
  });

  it("Mark as Read saves through save_hub_course_progress, not this device", async () => {
    renderPage();
    await screen.findByText("Start");
    fireEvent.click(screen.getByRole("button", { name: "Mark as Read" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Read"));
    expect(db.rpc).toHaveBeenCalledWith("save_hub_course_progress", { p_course_id: "annuities", p_item_id: "intro", p_kind: "lesson" });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(await screen.findByText("1 of 6 read")).toBeInTheDocument();
  });

  it("a failed save says so and leaves the module unread", async () => {
    db.rpc.mockResolvedValue({ data: null, error: { message: "network" } });
    renderPage();
    await screen.findByText("Start");
    fireEvent.click(screen.getByRole("button", { name: "Mark as Read" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Progress didn't save", expect.anything()));
    expect(screen.getByRole("button", { name: "Mark as Read" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("a failed read offers a working retry instead of a zero", async () => {
    db.readError = { message: "boom" };
    renderPage();
    const retry = await screen.findByRole("button", { name: "Load your progress" });
    db.readError = null;
    db.rows = [{ item_id: "types", kind: "lesson" }];
    fireEvent.click(retry);
    expect(await screen.findByText("1 of 6 read")).toBeInTheDocument();
  });

  it("signed out, progress stays on this device only", async () => {
    authState.user = null;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(["intro"]));
    renderPage();
    expect(await screen.findByText("1 of 6 read")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Module 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as Read" }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]")).toEqual(["intro", "types"]);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
