import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Training never gates the job (Sam 2026-12-04). On 2026-12-18 the Scripts page showed a lock screen to
// 129 of 142 active agents because it waited on required training. Scripts now open for everyone on the team.

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "user-1" }, isAdmin: false, isManager: false, isVa: false, isVaManager: false } as Record<string, unknown>,
  agents: { data: [{ id: "agent-1" }], error: null } as { data: unknown; error: unknown },
  tables: [] as string[],
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      mocks.tables.push(table);
      const result = table === "agents"
        ? mocks.agents
        : { data: [{ id: "s1", title: "Inbound Open", category: "inbound", body: "Hi {first_name}", tags: [], author_name: null, sort_order: 1 }], error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "limit", "order"]) q[m] = () => q;
      q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
      return q;
    },
  },
}));

import Scripts from "@/pages/Scripts";

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Scripts /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.auth = { user: { id: "user-1" }, isAdmin: false, isManager: false, isVa: false, isVaManager: false };
  mocks.agents = { data: [{ id: "agent-1" }], error: null };
  mocks.tables = [];
});

describe("Scripts are open to everyone on the team", () => {
  it("opens the library for an agent whatever their training progress", async () => {
    mount();
    expect(await screen.findByText("Inbound Open")).toBeInTheDocument();
    expect(screen.queryByText(/unlock/i)).toBeNull();
    expect(mocks.tables).not.toContain("v_training_required_completion");
  });

  it("fails open when the agent lookup errors, so a blip never locks a real agent out", async () => {
    mocks.agents = { data: null, error: new Error("network") };
    mount();
    expect(await screen.findByText("Inbound Open")).toBeInTheDocument();
  });

  it("gives a signed-in applicant with no agent row a next step, not a lock", async () => {
    mocks.agents = { data: [], error: null };
    mount();
    expect(await screen.findByText("Scripts open the day you join the team")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the licensing steps" })).toHaveAttribute("href", "/get-licensed");
  });

  it("keeps the training gate out of the hook and the copy", () => {
    const hook = readFileSync("src/hooks/useScriptsUnlocked.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(hook).not.toContain("v_training_required_completion");
    expect(hook).not.toContain("required_complete");
    const page = readFileSync("src/pages/Scripts.tsx", "utf8");
    expect(page).not.toMatch(/unlock when your required training/i);
    expect(page).not.toMatch(/required modules passed/i);
    const help = readFileSync("src/pages/HelpCenter.tsx", "utf8");
    expect(help).not.toMatch(/unlock/i);
  });
});
